//! WebSocket messages between client and server (SPEC.md §12–13).
//!
//! These types are the single source of truth for the protocol: `cargo test` generates the
//! TypeScript types in `packages/protocol` from them (SPEC.md §4, shared contracts).
//!
//! The server never decrypts anything. The `ciphertext` of a location envelope is opaque to
//! it; how it is produced is defined in `docs/CRYPTOGRAPHY.md`. The sender's signature is
//! inside it, so the server holds no proof of who sent what to whom. The server verifies
//! the signatures of registration and sign-in (`auth`) and of location-key certificates
//! (`location_keys`).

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
    /// The recipient's location key the envelope is encrypted to. Opaque to the server.
    pub key_id: Uuid,
    /// Base64url of 161 bytes: the encapsulated key and the sealed payload and signature
    /// (docs/CRYPTOGRAPHY.md, "Location envelope"). Opaque to the server.
    pub ciphertext: String,
}

/// A location key with its certificate (docs/CRYPTOGRAPHY.md, "Location keys"): the body of
/// `PUT /location-keys`, and what friends get to encrypt to. Clients verify it against the
/// signing key they pinned; the server can withhold a certificate but not forge one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct LocationKeyCertificate {
    pub key_id: Uuid,
    /// Senders stop using the key at this time (ms since epoch).
    #[ts(type = "number")]
    pub not_after: i64,
    /// X25519 public key, 32 bytes, base64url.
    pub public_key: String,
    /// Ed25519 signature of the owner over the certificate, 64 bytes, base64url.
    pub signature: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize, TS)]
#[serde(tag = "type", rename_all = "camelCase")]
#[ts(export)]
pub enum ClientMessage {
    /// The first message of every connection: the app session's ID, a random UUID the
    /// client draws once per app session and keeps across reconnects. Envelopes on this
    /// connection must carry it as `sessionId` (docs/CRYPTOGRAPHY.md, "Replay protection").
    /// Nothing else is accepted before it, and it is refused afterwards.
    #[serde(rename_all = "camelCase")]
    Hello { session_id: Uuid },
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
    /// The answer to `hello`.
    Welcome {
        protocol_version: u32,
        identity_id: Uuid,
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
    /// A verified friend uploaded a new location key: encrypt to it from now on.
    #[serde(rename_all = "camelCase")]
    LocationKey {
        identity_id: Uuid,
        certificate: LocationKeyCertificate,
    },
    /// A verified friend set or changed the profile they send you.
    #[serde(rename_all = "camelCase")]
    Profile {
        identity_id: Uuid,
        profile: EncryptedProfile,
    },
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

/// `POST /auth/challenge` (optional body). With `identityId`, the challenge is for signing
/// in as that identity and counts against the sign-in limits; without, it is anonymous (for
/// registering).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct ChallengeRequest {
    #[serde(default)]
    #[ts(optional)]
    pub identity_id: Option<Uuid>,
}

/// The answer to `POST /auth/challenge`.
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

/// `POST /auth/revoke`: a revocation certificate (docs/CRYPTOGRAPHY.md, "Revoking an
/// identity"). It names the whole identity, so that it also works without a session and
/// for an identity that was deleted before.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RevokeRequest {
    pub identity_id: Uuid,
    /// Ed25519 public key, 32 bytes.
    pub signing_key: String,
    /// X25519 public key, 32 bytes.
    pub encryption_key: String,
    /// Ed25519 signature over the revocation message, 64 bytes.
    pub signature: String,
}

/// `POST /revocations`: asks which of these identities were revoked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RevocationQuery {
    pub identity_ids: Vec<Uuid>,
}

/// The answer to `RevocationQuery`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct Revocations {
    pub revoked: Vec<RevocationNotice>,
}

/// An identity was revoked. The signature is the identity's own, over the revocation
/// message: the recipient rebuilds that from the keys it pinned and trusts nothing else.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RevocationNotice {
    pub identity_id: Uuid,
    /// 64 bytes.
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

// ------------------------------------------------------------------------ invitations
//
// HTTP bodies of `/invitations` and `/friends` (SPEC.md §10, docs/CRYPTOGRAPHY.md "Friend
// connections").

/// An identity's public keys, base64url (32 bytes each).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct PublicIdentityBundle {
    pub identity_id: Uuid,
    /// Ed25519.
    pub signing_key: String,
    /// X25519.
    pub encryption_key: String,
}

/// `POST /invitations`. The client generates the token (32 random bytes, which go into the
/// QR code or link fragment) and sends only its hash: the server sees the token first when
/// someone redeems it (docs/CRYPTOGRAPHY.md, "Invitation tokens").
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct CreateInvitation {
    /// SHA-256 of the 32 token bytes, base64url.
    pub token_hash: String,
}

/// The answer to `POST /invitations`. The code is shown once and stays valid until the
/// invitation is redeemed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvitationCreated {
    pub invitation_id: Uuid,
    /// 8 Crockford base32 characters, to read out or type.
    pub code: String,
    pub expires_in_ms: u32,
}

/// `POST /invitations/redeem`: exactly one of `token` (32 bytes, base64url) and `code`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct RedeemInvitation {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub code: Option<String>,
}

/// An invitation as one participant sees it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct InvitationState {
    pub invitation_id: Uuid,
    /// Whether the viewer created the invitation (otherwise they redeemed it).
    pub inviter: bool,
    /// The other side's keys: the inviter's for the redeemer, the redeemer's for the inviter
    /// once redeemed. Check them against a scanned fingerprint before trusting them.
    pub peer: Option<PublicIdentityBundle>,
    pub confirmed_by_me: bool,
    pub confirmed_by_peer: bool,
    /// Both confirmed: the friendship exists.
    pub completed: bool,
    pub expires_in_ms: u32,
}

/// `POST /invitations/{id}/confirm`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct ConfirmInvitation {
    /// The confirming side checked the peer's key against a fingerprint it scanned.
    pub key_verified: bool,
}

/// `GET /friends`: one friend.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub struct FriendInfo {
    pub identity: PublicIdentityBundle,
    pub verified_by_me: bool,
    pub verified_by_them: bool,
    /// What the viewer allows for this friend.
    pub permissions: FriendPermissions,
    /// The friend's current location keys; empty unless both sides verified each other.
    pub location_keys: Vec<LocationKeyCertificate>,
    /// The friend's profile for the viewer, if they set one; never unless both sides
    /// verified each other.
    pub profile: Option<EncryptedProfile>,
    /// The version of the viewer's own profile that the server holds for this friend, so
    /// that the viewer's app knows when to send it (again).
    #[ts(type = "number | null")]
    pub my_profile_version: Option<u64>,
}

/// A display name and avatar, sealed by one friend for another (docs/CRYPTOGRAPHY.md,
/// "Profile"). The server cannot read it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct EncryptedProfile {
    /// The sender's counter of changes; the recipient keeps the highest it has seen.
    #[ts(type = "number")]
    pub profile_version: u64,
    /// The recipient's location key that the profile is sealed to.
    pub key_id: Uuid,
    /// 276 bytes, base64url: the same length for every profile.
    pub ciphertext: String,
}

/// `PUT /profiles`: the sender's profile, sealed once for each friend it goes to.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct PutProfiles {
    pub profiles: Vec<ProfileFor>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct ProfileFor {
    pub recipient_id: Uuid,
    pub profile: EncryptedProfile,
}

// ------------------------------------------------------------------------ permissions
//
// SPEC.md §11. Each side of a friendship sets its own direction; the relay checks both.

/// How exactly the owner's position is shared. Reduced on the sender's device before
/// encryption; the server only stores the choice (for the owner's other devices).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
#[ts(export)]
pub enum LocationPrecision {
    /// The full estimated position and floor.
    Precise,
    /// Snapped to the room or area (or a coarse grid) on the correct floor.
    Approximate,
}

/// `PUT /friends/{id}/permissions`: the owner's settings for one friend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct FriendPermissions {
    /// The owner shares their location with the friend.
    pub share_my_location: bool,
    /// The owner wants to see the friend's location.
    pub allow_viewing_their_location: bool,
    /// Only while the owner actively shares: no last known position is held for this friend.
    pub share_only_while_active: bool,
    pub location_precision: LocationPrecision,
}

impl FriendPermissions {
    /// The default for a new friendship (SPEC.md §11: sharing is active by default).
    pub const DEFAULT: Self = Self {
        share_my_location: true,
        allow_viewing_their_location: true,
        share_only_while_active: false,
        location_precision: LocationPrecision::Precise,
    };
}

/// `GET` and `PUT /sharing`: the global switch (SPEC.md §11, "global stop-sharing control").
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
#[ts(export)]
pub struct SharingState {
    pub active: bool,
}
