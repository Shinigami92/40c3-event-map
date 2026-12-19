//! Profiles (docs/CRYPTOGRAPHY.md, "Profile"): a display name and avatar that an identity
//! seals for each friend it verified. The server passes them on and keeps the latest per
//! sender and recipient in memory, never in the database. It cannot read them and checks
//! only their form: the recipient decides against the signing key it pinned.

use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::put;
use axum::{Json, Router};
use axum_extra::extract::CookieJar;

use crate::auth::{check_csrf, session_identity};
use crate::hub::{Hub, ProfileError};
use crate::protocol::PutProfiles;

pub fn routes() -> Router<Arc<Hub>> {
    Router::new().route("/profiles", put(upload))
}

/// `PUT /profiles`: the signed-in identity's profile, sealed once for each friend. Kept and
/// passed on only for friends verified in both directions; the answer does not say for
/// which, since the sender sees that in its friend list.
async fn upload(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(request): Json<PutProfiles>,
) -> Response {
    if let Err(status) = check_csrf(&hub, &headers) {
        return status.into_response();
    }
    let identity = match session_identity(&hub, &jar) {
        Ok(identity) => identity,
        Err(status) => return status.into_response(),
    };
    let profiles = request
        .profiles
        .into_iter()
        .map(|entry| (entry.recipient_id, entry.profile))
        .collect();
    match hub.set_profiles(identity, profiles) {
        Ok(_) => StatusCode::NO_CONTENT,
        Err(ProfileError::Unknown) => StatusCode::NOT_FOUND,
        Err(ProfileError::RateLimited) => StatusCode::TOO_MANY_REQUESTS,
        Err(ProfileError::TooMany | ProfileError::Invalid) => StatusCode::UNPROCESSABLE_ENTITY,
    }
    .into_response()
}
