//! Registration and sign-in over HTTP (docs/CRYPTOGRAPHY.md, "Authentication").

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer as _, SigningKey};
use event_map_server::auth::{login_message, register_message, verify};
use event_map_server::hub::IdentityKeys;
use event_map_server::{Config, Hub, SESSION_COOKIE};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use tower::ServiceExt as _;
use uuid::Uuid;

const ORIGIN: &str = "http://localhost:3040";

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

struct Response {
    status: StatusCode,
    cookie: Option<String>,
    body: Value,
}

async fn call(app: &Router, method: &str, path: &str, body: Option<Value>, csrf: bool) -> Response {
    call_with(app, method, path, body, csrf, ORIGIN, None).await
}

async fn call_with(
    app: &Router,
    method: &str,
    path: &str,
    body: Option<Value>,
    csrf: bool,
    origin: &str,
    cookie: Option<&str>,
) -> Response {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("origin", origin)
        .header("content-type", "application/json");
    if csrf {
        request = request.header("x-event-map", "1");
    }
    if let Some(token) = cookie {
        request = request.header("cookie", format!("{SESSION_COOKIE}={token}"));
    }
    let body = body.map_or_else(Body::empty, |b| Body::from(b.to_string()));
    let response = app
        .clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let cookie = response
        .headers()
        .get("set-cookie")
        .map(|v| v.to_str().unwrap().to_owned());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Response {
        status,
        cookie,
        body,
    }
}

fn token_of(cookie: &str) -> &str {
    cookie
        .strip_prefix(&format!("{SESSION_COOKIE}="))
        .and_then(|rest| rest.split(';').next())
        .unwrap()
}

struct Identity {
    id: Uuid,
    key: SigningKey,
    encryption: [u8; 32],
}

impl Identity {
    fn new(seed: u8) -> Self {
        Self {
            id: Uuid::new_v4(),
            key: SigningKey::from_bytes(&[seed; 32]),
            encryption: [seed.wrapping_add(1); 32],
        }
    }

    fn keys(&self) -> IdentityKeys {
        IdentityKeys {
            signing: self.key.verifying_key().to_bytes(),
            encryption: self.encryption,
        }
    }
}

async fn challenge(app: &Router) -> (String, [u8; 32]) {
    let response = call(app, "POST", "/auth/challenge", None, true).await;
    assert_eq!(response.status, StatusCode::OK);
    let nonce: [u8; 32] = URL_SAFE_NO_PAD
        .decode(response.body["nonce"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    (
        response.body["challengeId"].as_str().unwrap().to_owned(),
        nonce,
    )
}

async fn register(app: &Router, identity: &Identity) -> Response {
    let (challenge_id, nonce) = challenge(app).await;
    let message = register_message(ORIGIN, &nonce, identity.id, &identity.keys());
    let body = json!({
        "identityId": identity.id,
        "signingKey": b64(&identity.keys().signing),
        "encryptionKey": b64(&identity.encryption),
        "challengeId": challenge_id,
        "signature": b64(&identity.key.sign(&message).to_bytes()),
    });
    call(app, "POST", "/auth/register", Some(body), true).await
}

fn app() -> (Arc<Hub>, Router) {
    let hub = Arc::new(Hub::new(Config::default()));
    (Arc::clone(&hub), event_map_server::router(hub))
}

#[test]
fn shared_test_vectors_verify() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../packages/crypto/test-vectors/v1.json"
    ))
    .unwrap();
    let alice = &vectors["alice"];
    let auth = &vectors["auth"];
    let bytes = |v: &Value| URL_SAFE_NO_PAD.decode(v.as_str().unwrap()).unwrap();
    let id: Uuid = alice["identityId"].as_str().unwrap().parse().unwrap();
    let keys = IdentityKeys {
        signing: bytes(&alice["signingKey"]).try_into().unwrap(),
        encryption: bytes(&alice["encryptionKey"]).try_into().unwrap(),
    };
    let nonce: [u8; 32] = bytes(&auth["nonce"]).try_into().unwrap();
    let origin = auth["origin"].as_str().unwrap();

    let register = register_message(origin, &nonce, id, &keys);
    let login = login_message(origin, &nonce, id);
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    assert_eq!(hex(&register), auth["registerMessage"].as_str().unwrap());
    assert_eq!(hex(&login), auth["loginMessage"].as_str().unwrap());
    let signature = |v: &Value| -> [u8; 64] { bytes(v).try_into().unwrap() };
    assert!(verify(
        &keys.signing,
        &register,
        &signature(&auth["registerSignature"])
    ));
    assert!(verify(
        &keys.signing,
        &login,
        &signature(&auth["loginSignature"])
    ));
    assert!(!verify(
        &keys.signing,
        &login,
        &signature(&auth["registerSignature"])
    ));
}

#[tokio::test]
async fn registers_signs_in_and_out() {
    let (hub, app) = app();
    let alice = Identity::new(7);
    let registered = register(&app, &alice).await;
    assert_eq!(registered.status, StatusCode::OK);
    assert_eq!(registered.body["identityId"], json!(alice.id));
    let cookie = registered.cookie.unwrap();
    for attribute in ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"] {
        assert!(cookie.contains(attribute), "{cookie}");
    }
    assert!(cookie.starts_with("__Host-session="));
    assert_eq!(hub.identity_keys(alice.id), Some(alice.keys()));

    // Sign in again later, with a new challenge.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice.key.sign(&login_message(ORIGIN, &nonce, alice.id));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    let login = call(&app, "POST", "/auth/login", Some(body), true).await;
    assert_eq!(login.status, StatusCode::OK);
    let token = token_of(login.cookie.as_deref().unwrap()).to_owned();

    let session = call_with(
        &app,
        "GET",
        "/auth/session",
        None,
        false,
        ORIGIN,
        Some(&token),
    )
    .await;
    assert_eq!(session.status, StatusCode::OK);
    assert_eq!(session.body["identityId"], json!(alice.id));

    let logout = call_with(
        &app,
        "POST",
        "/auth/logout",
        None,
        true,
        ORIGIN,
        Some(&token),
    )
    .await;
    assert_eq!(logout.status, StatusCode::NO_CONTENT);
    let after = call_with(
        &app,
        "GET",
        "/auth/session",
        None,
        false,
        ORIGIN,
        Some(&token),
    )
    .await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn challenges_are_single_use_even_after_a_failed_attempt() {
    let (_, app) = app();
    let alice = Identity::new(1);
    assert_eq!(register(&app, &alice).await.status, StatusCode::OK);
    let (challenge_id, nonce) = challenge(&app).await;
    let message = login_message(ORIGIN, &nonce, alice.id);
    let good = b64(&alice.key.sign(&message).to_bytes());
    let bad = b64(&Identity::new(2).key.sign(&message).to_bytes());
    let attempt = |signature: String| json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": signature });
    let wrong = call(&app, "POST", "/auth/login", Some(attempt(bad)), true).await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    // The challenge is gone: the correct signature is now useless too (no replay, no retry).
    let replay = call(&app, "POST", "/auth/login", Some(attempt(good)), true).await;
    assert_eq!(replay.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn signatures_are_bound_to_the_origin_and_the_purpose() {
    let mut config = Config::default();
    config
        .allowed_origins
        .push("https://other.example".to_owned());
    let app = event_map_server::router(Arc::new(Hub::new(config)));
    let alice = Identity::new(3);
    assert_eq!(register(&app, &alice).await.status, StatusCode::OK);

    // Signed for another origin.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice
        .key
        .sign(&login_message("https://other.example", &nonce, alice.id));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    assert_eq!(
        call(&app, "POST", "/auth/login", Some(body), true)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );

    // A registration signature used to sign in.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice
        .key
        .sign(&register_message(ORIGIN, &nonce, alice.id, &alice.keys()));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    assert_eq!(
        call(&app, "POST", "/auth/login", Some(body), true)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn rejects_cross_site_requests_and_duplicates() {
    let (_, app) = app();
    let missing_header = call(&app, "POST", "/auth/challenge", None, false).await;
    assert_eq!(missing_header.status, StatusCode::FORBIDDEN);
    let foreign = call_with(
        &app,
        "POST",
        "/auth/challenge",
        None,
        true,
        "https://evil.example",
        None,
    )
    .await;
    assert_eq!(foreign.status, StatusCode::FORBIDDEN);

    let alice = Identity::new(4);
    assert_eq!(register(&app, &alice).await.status, StatusCode::OK);
    // Same ID again, even with valid keys: taken.
    let again = Identity {
        id: alice.id,
        ..Identity::new(5)
    };
    assert_eq!(register(&app, &again).await.status, StatusCode::CONFLICT);

    // Proof of possession: a registration signed with a different key fails.
    let (challenge_id, nonce) = challenge(&app).await;
    let mallory = Identity::new(6);
    let message = register_message(ORIGIN, &nonce, mallory.id, &mallory.keys());
    let body = json!({
        "identityId": mallory.id,
        "signingKey": b64(&mallory.keys().signing),
        "encryptionKey": b64(&mallory.encryption),
        "challengeId": challenge_id,
        "signature": b64(&alice.key.sign(&message).to_bytes()),
    });
    assert_eq!(
        call(&app, "POST", "/auth/register", Some(body), true)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}
