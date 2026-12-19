//! Location-key certificates (docs/CRYPTOGRAPHY.md, "Location keys").
//!
//! Friends encrypt positions to an identity's short-lived X25519 location keys. The server
//! stores the certificates and hands them to the identity's verified friends. It checks
//! what it stores, so that it does not pass on what a client would refuse, but the clients
//! do not rely on that: they verify every certificate against the signing key they pinned.

use std::sync::Arc;

use axum::extract::State;
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::put;
use axum::{Json, Router};
use axum_extra::extract::CookieJar;
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use uuid::Uuid;

use crate::auth::{check_csrf, session_identity};
use crate::hub::{Hub, LocationKey, LocationKeyError};
use crate::protocol::LocationKeyCertificate;

const CERTIFICATE_CONTEXT: &[u8] = b"event-map/location-key/v1\0";

pub fn routes() -> Router<Arc<Hub>> {
    Router::new().route("/location-keys", put(upload))
}

/// `"event-map/location-key/v1" 0x00 || identityId (16) || keyId (16) || notAfter (8)
///  || locationKey (32)`: what the identity signs.
pub fn certificate_bytes(identity_id: Uuid, key: &LocationKey) -> Vec<u8> {
    [
        CERTIFICATE_CONTEXT,
        identity_id.as_bytes(),
        key.key_id.as_bytes(),
        &u64::try_from(key.not_after).unwrap_or(0).to_be_bytes(),
        &key.public_key,
    ]
    .concat()
}

/// The X25519 public keys of low order (RFC 7748 §6.1): 0, 1, the two of order 8, and
/// `p − 1`, `p` and `p + 1`. An agreement with one of them is all zero whatever the other
/// key is, so nothing may be encrypted to them (RFC 9180 §7.1.4).
const LOW_ORDER: [[u8; 32]; 7] = [
    [0; 32],
    [
        1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
        0, 0,
    ],
    [
        0xe0, 0xeb, 0x7a, 0x7c, 0x3b, 0x41, 0xb8, 0xae, 0x16, 0x56, 0xe3, 0xfa, 0xf1, 0x9f, 0xc4,
        0x6a, 0xda, 0x09, 0x8d, 0xeb, 0x9c, 0x32, 0xb1, 0xfd, 0x86, 0x62, 0x05, 0x16, 0x5f, 0x49,
        0xb8, 0x00,
    ],
    [
        0x5f, 0x9c, 0x95, 0xbc, 0xa3, 0x50, 0x8c, 0x24, 0xb1, 0xd0, 0xb1, 0x55, 0x9c, 0x83, 0xef,
        0x5b, 0x04, 0x44, 0x5c, 0xc4, 0x58, 0x1c, 0x8e, 0x86, 0xd8, 0x22, 0x4e, 0xdd, 0xd0, 0x9f,
        0x11, 0x57,
    ],
    [
        0xec, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0x7f,
    ],
    [
        0xed, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0x7f,
    ],
    [
        0xee, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
        0xff, 0x7f,
    ],
];

/// Whether an X25519 public key is of low order. X25519 ignores the top bit of a public
/// key, so it is ignored here too.
pub fn is_low_order(key: &[u8; 32]) -> bool {
    let mut masked = *key;
    masked[31] &= 0x7f;
    LOW_ORDER.contains(&masked)
}

/// Whether the certificate is one to store: a usable key, signed by the identity.
/// Its lifetime is checked against the clock by `Hub::add_location_key`.
pub fn verify(identity_id: Uuid, signing_key: &[u8; 32], key: &LocationKey) -> bool {
    key.not_after > 0
        && !is_low_order(&key.public_key)
        && crate::auth::verify(
            signing_key,
            &certificate_bytes(identity_id, key),
            &key.signature,
        )
}

fn decode<const N: usize>(text: &str) -> Option<[u8; N]> {
    URL_SAFE_NO_PAD.decode(text).ok()?.try_into().ok()
}

/// A certificate from its wire form, or None when a field does not have its length.
pub fn from_wire(certificate: &LocationKeyCertificate) -> Option<LocationKey> {
    Some(LocationKey {
        key_id: certificate.key_id,
        not_after: certificate.not_after,
        public_key: decode(&certificate.public_key)?,
        signature: decode(&certificate.signature)?,
    })
}

pub fn to_wire(key: &LocationKey) -> LocationKeyCertificate {
    LocationKeyCertificate {
        key_id: key.key_id,
        not_after: key.not_after,
        public_key: URL_SAFE_NO_PAD.encode(key.public_key),
        signature: URL_SAFE_NO_PAD.encode(key.signature),
    }
}

/// `PUT /location-keys`: stores a certificate of the signed-in identity and hands it to its
/// verified friends. Uploading a stored certificate again changes nothing, so a client can
/// make sure after every sign-in that the server has its current one.
async fn upload(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    Json(certificate): Json<LocationKeyCertificate>,
) -> Response {
    if let Err(status) = check_csrf(&hub, &headers) {
        return status.into_response();
    }
    let identity = match session_identity(&hub, &jar) {
        Ok(identity) => identity,
        Err(status) => return status.into_response(),
    };
    let Some(key) = from_wire(&certificate) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match hub.add_location_key(identity, key) {
        Ok(()) => StatusCode::NO_CONTENT,
        Err(LocationKeyError::Unknown) => StatusCode::NOT_FOUND,
        Err(LocationKeyError::RateLimited) => StatusCode::TOO_MANY_REQUESTS,
        Err(LocationKeyError::Conflict) => StatusCode::CONFLICT,
        Err(LocationKeyError::Lifetime | LocationKeyError::Invalid) => {
            StatusCode::UNPROCESSABLE_ENTITY
        }
    }
    .into_response()
}
