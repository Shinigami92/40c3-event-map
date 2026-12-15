//! WebSocket messages between client and server (SPEC.md §12–13).
//!
//! These types are the single source of truth for the protocol: `cargo test` generates the
//! TypeScript types in `packages/protocol` from them (SPEC.md §4, shared contracts).
//!
//! The server never decrypts anything. `ciphertext` and `signature` of location envelopes
//! are opaque strings to it; how they are produced is defined in `docs/CRYPTOGRAPHY.md`.
//! The server verifies only the signatures of registration and sign-in (`auth`).

use serde::{Deserialize, Serialize};
use ts_rs::TS;
use uuid::Uuid;

pub const PROTOCOL_VERSION: u32 = 1;

/// One encrypted location update for one recipient (SPEC.md §12, message format).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EncryptedLocationEnvelope {
    pub protocol_version: u32,
    pub sender_id: Uuid,
    pub recipient_id: Uuid,
    /// The sending device's session; sequence numbers are per session.
    pub session_id: Uuid,
    pub sequence: u32,
    /// When the position was measured (ms since epoch).
    #[ts(type = "number")]
    pub timestamp: i64,
    /// End of the sender's last-known retention (ms since epoch), or null when it is off.
    #[ts(type = "number | null")]
    pub retain_until: Option<i64>,
    /// Base64url, opaque to the server.
    pub ciphertext: String,
    /// Base64url, opaque to the server (not verified until the crypto design is reviewed).
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum ClientMessage {
    /// Keeps the session and presence alive; send every `heartbeatIntervalMs`.
    Heartbeat,
    /// Location sharing is active again after `stopSharing`.
    StartSharing,
    /// Global stop: friends stop receiving positions and held positions are deleted.
    StopSharing,
    /// Envelopes for this update, one per authorized recipient.
    Location {
        envelopes: Vec<EncryptedLocationEnvelope>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum ServerMessage {
    #[serde(rename_all = "camelCase")]
    Welcome {
        protocol_version: u32,
        identity_id: Uuid,
        session_id: Uuid,
        heartbeat_interval_ms: u32,
        presence_ttl_ms: u32,
    },
    /// Whether a friend who shares with you is connected.
    #[serde(rename_all = "camelCase")]
    Presence { identity_id: Uuid, online: bool },
    /// A friend's position. `held` marks one the server kept for you while you were away.
    #[serde(rename_all = "camelCase")]
    Location {
        envelope: EncryptedLocationEnvelope,
        held: bool,
    },
    /// The friend stopped sharing: forget their position.
    #[serde(rename_all = "camelCase")]
    SharingStopped { identity_id: Uuid },
    /// A message or envelope of yours was refused. Authorization failures are never
    /// reported: they would tell the sender a recipient's private settings.
    #[serde(rename_all = "camelCase")]
    Rejected {
        code: RejectCode,
        #[ts(type = "number | null")]
        sequence: Option<u32>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum RejectCode {
    /// Not valid JSON, or not a known message.
    InvalidMessage,
    UnsupportedVersion,
    RateLimited,
    TooManyEnvelopes,
    TooLarge,
    /// `senderId` or `sessionId` does not belong to this connection.
    WrongSender,
    /// Older than the maximum message age, or too far in the future.
    Stale,
    /// Sequence number not greater than the last one of this session.
    OutOfOrder,
    /// `retainUntil` before the timestamp or beyond the maximum retention.
    InvalidRetention,
    /// Sharing is stopped; send `startSharing` first.
    NotSharing,
}

// ------------------------------------------------------------------------ authentication
//
// HTTP bodies of `/auth/*` (docs/CRYPTOGRAPHY.md, "Authentication"). Byte fields are
// base64url without padding.

/// `POST /auth/challenge`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct AuthChallenge {
    pub challenge_id: Uuid,
    /// 32 random bytes.
    pub nonce: String,
    /// How long the challenge can be used.
    pub expires_in_ms: u32,
}

/// `POST /auth/register`: a new identity with proof of possession of its signing key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RegisterRequest {
    pub identity_id: Uuid,
    /// Ed25519 public key, 32 bytes.
    pub signing_key: String,
    /// X25519 public key, 32 bytes.
    pub encryption_key: String,
    pub challenge_id: Uuid,
    /// Ed25519 signature over the registration message, 64 bytes.
    pub signature: String,
}

/// `POST /auth/login`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LoginRequest {
    pub identity_id: Uuid,
    pub challenge_id: Uuid,
    /// Ed25519 signature over the sign-in message, 64 bytes.
    pub signature: String,
}

/// `GET /auth/session` and the answer to a successful registration or sign-in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct SessionInfo {
    pub identity_id: Uuid,
}
