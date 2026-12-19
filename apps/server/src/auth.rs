//! Registration and sign-in by challenge-response with the identity signing key
//! (SPEC.md §9, docs/CRYPTOGRAPHY.md "Authentication").
//!
//! The signed bytes are rebuilt here exactly as the client builds them
//! (`packages/crypto/src/auth.ts`); `packages/crypto/test-vectors/v1.json` checks both.

use std::net::IpAddr;
use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use axum_extra::extract::CookieJar;
use axum_extra::extract::cookie::{Cookie, SameSite};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signature, VerifyingKey};
use uuid::Uuid;

use crate::hub::{Hub, IdentityKeys, RegisterError, RevokeError};
use crate::limits::{Action, ClientAddress};
use crate::protocol::{
    AuthChallenge, ChallengeRequest, LoginRequest, RegisterRequest, RevokeRequest, SessionInfo,
};
use crate::ws::SESSION_COOKIE;

/// Header that state-changing requests must carry. Cross-site forms cannot set it, and
/// cross-site scripts cannot send it without a CORS preflight the server never allows.
pub const CSRF_HEADER: &str = "x-event-map";

const REGISTER_CONTEXT: &[u8] = b"event-map/register/v1\0";
const LOGIN_CONTEXT: &[u8] = b"event-map/login/v1\0";
const IDENTITY_CONTEXT: &[u8] = b"event-map/identity/v1\0";
const REVOKE_CONTEXT: &[u8] = b"event-map/revoke/v1\0";

pub fn routes() -> Router<Arc<Hub>> {
    Router::new()
        .route("/auth/challenge", post(challenge))
        .route("/auth/register", post(register))
        .route("/auth/login", post(login))
        .route("/auth/logout", post(logout))
        .route("/auth/identity", delete(delete_identity))
        .route("/auth/revoke", post(revoke))
        .route("/auth/session", get(session))
}

/// `"event-map/identity/v1" 0x00 || identityId (16) || signingKey (32) || encryptionKey (32)`
pub fn identity_bundle(id: Uuid, keys: &IdentityKeys) -> Vec<u8> {
    [
        IDENTITY_CONTEXT,
        id.as_bytes(),
        &keys.signing,
        &keys.encryption,
    ]
    .concat()
}

fn length_prefixed(text: &str) -> Vec<u8> {
    let length = u32::try_from(text.len()).unwrap_or(u32::MAX);
    [&length.to_be_bytes()[..], text.as_bytes()].concat()
}

pub fn register_message(origin: &str, nonce: &[u8; 32], id: Uuid, keys: &IdentityKeys) -> Vec<u8> {
    [
        REGISTER_CONTEXT,
        &length_prefixed(origin),
        nonce,
        &identity_bundle(id, keys),
    ]
    .concat()
}

pub fn login_message(origin: &str, nonce: &[u8; 32], id: Uuid) -> Vec<u8> {
    [
        LOGIN_CONTEXT,
        &length_prefixed(origin),
        nonce,
        id.as_bytes(),
    ]
    .concat()
}

/// `"event-map/revoke/v1" 0x00 || identityBundle`: what a revocation certificate signs.
/// Bound to no origin and no challenge: it is made once, kept away from the device, and
/// must work on whatever server the identity is registered with later.
pub fn revoke_message(id: Uuid, keys: &IdentityKeys) -> Vec<u8> {
    [REVOKE_CONTEXT, &identity_bundle(id, keys)].concat()
}

/// Strict Ed25519 verification (rejects malleable and small-order encodings).
pub fn verify(signing_key: &[u8; 32], message: &[u8], signature: &[u8; 64]) -> bool {
    VerifyingKey::from_bytes(signing_key).is_ok_and(|key| {
        key.verify_strict(message, &Signature::from_bytes(signature))
            .is_ok()
    })
}

fn decode<const N: usize>(text: &str) -> Option<[u8; N]> {
    URL_SAFE_NO_PAD.decode(text).ok()?.try_into().ok()
}

/// CSRF protection for state-changing requests: an allowed `Origin` and the custom header.
/// Returns the origin, which the signatures are bound to.
pub fn check_csrf(hub: &Hub, headers: &HeaderMap) -> Result<String, StatusCode> {
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok())
        .filter(|origin| hub.config().allowed_origins.iter().any(|o| o == origin))
        .ok_or(StatusCode::FORBIDDEN)?;
    if headers.get(CSRF_HEADER).and_then(|v| v.to_str().ok()) != Some("1") {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(origin.to_owned())
}

/// The signed-in identity of the request's session cookie.
pub fn session_identity(hub: &Hub, jar: &CookieJar) -> Result<Uuid, StatusCode> {
    jar.get(SESSION_COOKIE)
        .and_then(|cookie| hub.authenticate(cookie.value()))
        .ok_or(StatusCode::UNAUTHORIZED)
}

fn check_request(
    hub: &Hub,
    headers: &HeaderMap,
    client: Option<IpAddr>,
    action: Action,
) -> Result<String, StatusCode> {
    let origin = check_csrf(hub, headers)?;
    if !hub.admit_request(client, action) {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    Ok(origin)
}

/// A browser-session cookie: no `Max-Age`, the server enforces the lifetime, and the client
/// signs in again with its keys whenever the cookie is gone.
fn session_cookie(token: String) -> Cookie<'static> {
    Cookie::build((SESSION_COOKIE, token))
        .path("/")
        .http_only(true)
        .secure(true)
        .same_site(SameSite::Strict)
        .build()
}

/// Removes the session cookie. It must carry the same attributes as the cookie itself:
/// browsers ignore a `Set-Cookie` for a `__Host-` name without `Secure`.
fn removed_session_cookie(jar: CookieJar) -> CookieJar {
    jar.remove(session_cookie(String::new()))
}

fn signed_in(hub: &Hub, jar: CookieJar, identity_id: Uuid) -> Response {
    if !hub.admit_session(identity_id) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    match hub.issue_session(identity_id) {
        Some(token) => (
            jar.add(session_cookie(token)),
            Json(SessionInfo { identity_id }),
        )
            .into_response(),
        None => StatusCode::INTERNAL_SERVER_ERROR.into_response(),
    }
}

/// The body is optional: `{ "identityId": … }` asks for a challenge to sign in with that
/// identity, which counts against the sign-in limits instead of the anonymous ones.
async fn challenge(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    body: axum::body::Bytes,
) -> Response {
    let request = if body.is_empty() {
        ChallengeRequest { identity_id: None }
    } else {
        match serde_json::from_slice::<ChallengeRequest>(&body) {
            Ok(request) => request,
            Err(_) => return StatusCode::BAD_REQUEST.into_response(),
        }
    };
    let action = match request.identity_id {
        Some(identity_id) if hub.sign_in_challenge(identity_id) => Action::SignIn,
        _ => Action::Auth,
    };
    if let Err(status) = check_request(&hub, &headers, client, action) {
        return status.into_response();
    }
    let Some((challenge_id, nonce)) = hub.create_challenge() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    let expires_in_ms =
        u32::try_from(hub.config().challenge_lifetime.as_millis()).unwrap_or(u32::MAX);
    Json(AuthChallenge {
        challenge_id,
        nonce: URL_SAFE_NO_PAD.encode(nonce),
        expires_in_ms,
    })
    .into_response()
}

async fn register(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    jar: CookieJar,
    Json(request): Json<RegisterRequest>,
) -> Response {
    let origin = match check_request(&hub, &headers, client, Action::Register) {
        Ok(origin) => origin,
        Err(status) => return status.into_response(),
    };
    // Consumed first, so a failed attempt cannot be retried with the same challenge.
    let nonce = hub.take_challenge(request.challenge_id);
    let (Some(nonce), Some(signing), Some(encryption), Some(signature)) = (
        nonce,
        decode::<32>(&request.signing_key),
        decode::<32>(&request.encryption_key),
        decode::<64>(&request.signature),
    ) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let keys = IdentityKeys {
        signing,
        encryption,
    };
    let message = register_message(&origin, &nonce, request.identity_id, &keys);
    if !verify(&keys.signing, &message, &signature) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match hub.register_identity(request.identity_id, keys) {
        Ok(()) => signed_in(&hub, jar, request.identity_id),
        Err(RegisterError::Exists) => StatusCode::CONFLICT.into_response(),
        Err(RegisterError::Revoked) => StatusCode::GONE.into_response(),
        Err(RegisterError::Full) => StatusCode::SERVICE_UNAVAILABLE.into_response(),
    }
}

async fn login(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    jar: CookieJar,
    Json(request): Json<LoginRequest>,
) -> Response {
    let origin = match check_request(&hub, &headers, client, Action::SignIn) {
        Ok(origin) => origin,
        Err(status) => return status.into_response(),
    };
    let nonce = hub.take_challenge(request.challenge_id);
    let (Some(nonce), Some(signature)) = (nonce, decode::<64>(&request.signature)) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    // Unknown identities and wrong signatures look the same from outside.
    let Some(keys) = hub.identity_keys(request.identity_id) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    let message = login_message(&origin, &nonce, request.identity_id);
    if !verify(&keys.signing, &message, &signature) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    signed_in(&hub, jar, request.identity_id)
}

async fn logout(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    jar: CookieJar,
) -> Response {
    if let Err(status) = check_request(&hub, &headers, client, Action::Auth) {
        return status.into_response();
    }
    if let Some(cookie) = jar.get(SESSION_COOKIE) {
        hub.revoke_session(cookie.value());
    }
    (removed_session_cookie(jar), StatusCode::NO_CONTENT).into_response()
}

/// Deletes the signed-in identity on the server for good (`Hub::delete_identity`). The app
/// deletes the keys on the device afterwards.
async fn delete_identity(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    jar: CookieJar,
) -> Response {
    if let Err(status) = check_request(&hub, &headers, client, Action::Auth) {
        return status.into_response();
    }
    let identity_id = match session_identity(&hub, &jar) {
        Ok(identity_id) => identity_id,
        Err(status) => return status.into_response(),
    };
    hub.delete_identity(identity_id);
    tracing::info!("identity deleted by its owner");
    (removed_session_cookie(jar), StatusCode::NO_CONTENT).into_response()
}

/// `POST /auth/revoke`: revokes an identity for good with its revocation certificate
/// (`Hub::revoke_identity`). No session: the certificate is used when the device with the
/// keys is lost. Whoever sends it needs the identity's signature, and learns nothing about
/// an ID from the answer: an unknown ID and other keys are refused alike.
async fn revoke(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    Json(request): Json<RevokeRequest>,
) -> Response {
    if let Err(status) = check_request(&hub, &headers, client, Action::Auth) {
        return status.into_response();
    }
    let (Some(signing), Some(encryption), Some(signature)) = (
        decode::<32>(&request.signing_key),
        decode::<32>(&request.encryption_key),
        decode::<64>(&request.signature),
    ) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    let keys = IdentityKeys {
        signing,
        encryption,
    };
    let message = revoke_message(request.identity_id, &keys);
    if !verify(&keys.signing, &message, &signature) {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    match hub.revoke_identity(request.identity_id, &keys, signature) {
        Ok(()) => {
            tracing::info!("identity revoked");
            StatusCode::NO_CONTENT.into_response()
        }
        Err(RevokeError::Unknown) => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn session(State(hub): State<Arc<Hub>>, jar: CookieJar) -> Response {
    match session_identity(&hub, &jar) {
        Ok(identity_id) => Json(SessionInfo { identity_id }).into_response(),
        Err(status) => status.into_response(),
    }
}
