//! Invitations and friendships over HTTP (SPEC.md §10, docs/CRYPTOGRAPHY.md "Friend
//! connections"). All routes need a session; state-changing ones also pass the CSRF check.
//!
//! The server hands out public keys only. Whether a key is trusted is decided on the
//! clients, against fingerprints they scanned or safety numbers their users compared.

use std::sync::Arc;

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post, put};
use axum::{Json, Router};
use axum_extra::extract::CookieJar;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use uuid::Uuid;

use crate::auth::{check_csrf, session_identity};
use crate::hub::{Hub, IdentityKeys, InvitationError, InvitationSecret, InvitationView};
use crate::limits::{Action, ClientAddress};
use crate::protocol::{
    ConfirmInvitation, CreateInvitation, FriendInfo, FriendPermissions, InvitationCreated,
    InvitationState, PublicIdentityBundle, RedeemInvitation, SharingState,
};

pub fn routes() -> Router<Arc<Hub>> {
    Router::new()
        .route("/invitations", post(create))
        .route("/invitations/redeem", post(redeem))
        .route("/invitations/{id}", get(show).delete(cancel))
        .route("/invitations/{id}/confirm", post(confirm))
        .route("/friends", get(list))
        .route("/friends/{id}", axum::routing::delete(remove))
        .route("/friends/{id}/verify", post(verify))
        .route("/friends/{id}/permissions", put(set_permissions))
        .route("/sharing", get(sharing).put(set_sharing))
}

fn bundle(id: Uuid, keys: &IdentityKeys) -> PublicIdentityBundle {
    PublicIdentityBundle {
        identity_id: id,
        signing_key: URL_SAFE_NO_PAD.encode(keys.signing),
        encryption_key: URL_SAFE_NO_PAD.encode(keys.encryption),
    }
}

fn millis(duration: std::time::Duration) -> u32 {
    u32::try_from(duration.as_millis()).unwrap_or(u32::MAX)
}

fn state(viewer: Uuid, view: &InvitationView) -> InvitationState {
    InvitationState {
        invitation_id: view.id,
        inviter: view.inviter == viewer,
        peer: view.peer.map(|(id, keys)| bundle(id, &keys)),
        confirmed_by_me: view.confirmed_by_me,
        confirmed_by_peer: view.confirmed_by_peer,
        completed: view.completed,
        expires_in_ms: millis(view.expires_in),
    }
}

/// 32 bytes in base64url (a token or its hash).
fn bytes32(text: &str) -> Option<[u8; 32]> {
    URL_SAFE_NO_PAD.decode(text).ok()?.try_into().ok()
}

fn error(error: InvitationError) -> Response {
    match error {
        InvitationError::NotFound => StatusCode::NOT_FOUND,
        InvitationError::OwnInvitation => StatusCode::UNPROCESSABLE_ENTITY,
        InvitationError::AlreadyFriends | InvitationError::TokenInUse => StatusCode::CONFLICT,
        InvitationError::RateLimited => StatusCode::TOO_MANY_REQUESTS,
        InvitationError::Unavailable => StatusCode::SERVICE_UNAVAILABLE,
        InvitationError::Closed => StatusCode::GONE,
    }
    .into_response()
}

/// The session's identity, after the CSRF check for state-changing requests.
fn caller(hub: &Hub, headers: &HeaderMap, jar: &CookieJar) -> Result<Uuid, Response> {
    check_csrf(hub, headers).map_err(IntoResponse::into_response)?;
    session_identity(hub, jar).map_err(IntoResponse::into_response)
}

async fn create(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    jar: CookieJar,
    Json(request): Json<CreateInvitation>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    let Some(token_hash) = bytes32(&request.token_hash) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if !hub.admit_request(client, Action::Invitation) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    match hub.create_invitation(identity, token_hash) {
        Ok(created) => Json(InvitationCreated {
            invitation_id: created.id,
            code: created.code,
            expires_in_ms: millis(created.expires_in),
        })
        .into_response(),
        Err(e) => error(e),
    }
}

async fn redeem(
    State(hub): State<Arc<Hub>>,
    ClientAddress(client): ClientAddress,
    headers: HeaderMap,
    jar: CookieJar,
    Json(request): Json<RedeemInvitation>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    let secret = match (&request.token, &request.code) {
        (Some(token), None) => match bytes32(token) {
            Some(token) => InvitationSecret::Token(token),
            None => return StatusCode::BAD_REQUEST.into_response(),
        },
        (None, Some(code)) => InvitationSecret::Code(code),
        _ => return StatusCode::BAD_REQUEST.into_response(),
    };
    if !hub.admit_request(client, Action::Invitation) {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    }
    match hub.redeem_invitation(identity, secret) {
        Ok(view) => Json(state(identity, &view)).into_response(),
        Err(e) => error(e),
    }
}

async fn show(State(hub): State<Arc<Hub>>, jar: CookieJar, Path(id): Path<Uuid>) -> Response {
    let identity = match session_identity(&hub, &jar) {
        Ok(identity) => identity,
        Err(status) => return status.into_response(),
    };
    match hub.invitation(identity, id) {
        Some(view) => Json(state(identity, &view)).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn confirm(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Path(id): Path<Uuid>,
    Json(request): Json<ConfirmInvitation>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    match hub.confirm_invitation(identity, id, request.key_verified) {
        Some(view) => Json(state(identity, &view)).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn cancel(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Path(id): Path<Uuid>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    if hub.cancel_invitation(identity, id) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
    .into_response()
}

async fn list(State(hub): State<Arc<Hub>>, jar: CookieJar) -> Response {
    let identity = match session_identity(&hub, &jar) {
        Ok(identity) => identity,
        Err(status) => return status.into_response(),
    };
    let friends: Vec<FriendInfo> = hub
        .friends(identity)
        .into_iter()
        .map(|friend| FriendInfo {
            identity: bundle(friend.id, &friend.keys),
            verified_by_me: friend.verified_by_me,
            verified_by_them: friend.verified_by_them,
            permissions: friend.permissions,
            location_keys: friend
                .location_keys
                .iter()
                .map(crate::location_keys::to_wire)
                .collect(),
            profile: friend.profile,
            my_profile_version: friend.my_profile_version,
        })
        .collect();
    Json(friends).into_response()
}

async fn verify(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Path(id): Path<Uuid>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    if hub.verify_friend(identity, id) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
    .into_response()
}

async fn remove(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Path(id): Path<Uuid>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    if hub.unfriend(identity, id) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
    .into_response()
}

/// Changing a permission takes effect at once: revoking stops delivery and deletes held
/// positions of the relationship (SPEC.md §11, "Changing permissions").
async fn set_permissions(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Path(id): Path<Uuid>,
    Json(permissions): Json<FriendPermissions>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    if hub.set_permissions(identity, id, permissions) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::NOT_FOUND
    }
    .into_response()
}

async fn sharing(State(hub): State<Arc<Hub>>, jar: CookieJar) -> Response {
    let identity = match session_identity(&hub, &jar) {
        Ok(identity) => identity,
        Err(status) => return status.into_response(),
    };
    match hub.sharing(identity) {
        Some(active) => Json(SharingState { active }).into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn set_sharing(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(state): Json<SharingState>,
) -> Response {
    let identity = match caller(&hub, &headers, &jar) {
        Ok(identity) => identity,
        Err(response) => return response,
    };
    hub.set_sharing(identity, state.active);
    Json(state).into_response()
}
