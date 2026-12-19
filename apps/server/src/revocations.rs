//! Revocation notices (docs/CRYPTOGRAPHY.md, "Revoking an identity"). A revoked identity is
//! gone from its friends' lists like a deleted one; this tells them that it was revoked,
//! with the identity's own signature, which their apps check against the key they pinned.
//! The identity is revoked with `POST /auth/revoke` (`auth`).

use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use axum::{Json, Router};
use axum_extra::extract::CookieJar;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;

use crate::auth::{check_csrf, session_identity};
use crate::hub::Hub;
use crate::protocol::{RevocationNotice, RevocationQuery, Revocations};

/// The most IDs one request may ask for.
pub const MAX_IDS: usize = 64;

pub fn routes() -> Router<Arc<Hub>> {
    Router::new().route("/revocations", post(query))
}

/// `POST /revocations`: which of these identities were revoked. An app asks for the pinned
/// friends the server no longer lists. The answer names only IDs the asker sent, so it
/// confirms a revocation only to someone who knows the ID already.
async fn query(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(request): Json<RevocationQuery>,
) -> Response {
    if let Err(status) = check_csrf(&hub, &headers) {
        return status.into_response();
    }
    if let Err(status) = session_identity(&hub, &jar) {
        return status.into_response();
    }
    if request.identity_ids.len() > MAX_IDS {
        return StatusCode::UNPROCESSABLE_ENTITY.into_response();
    }
    let revoked = hub
        .revocations(&request.identity_ids)
        .into_iter()
        .map(|(identity_id, signature)| RevocationNotice {
            identity_id,
            signature: URL_SAFE_NO_PAD.encode(signature),
        })
        .collect();
    Json(Revocations { revoked }).into_response()
}
