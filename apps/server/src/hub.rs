//! Relay state: sessions, presence, friendships, permissions and held positions.
//!
//! Memory is authoritative while the server runs. Location data stays here only as
//! ciphertext and is never logged (SPEC.md §12–15); a restart loses presence, held
//! positions, sessions and invitations by design (§13). Identities, friendships (with
//! verifications and permissions) and location-key certificates are also written to
//! PostgreSQL (`store`, §14): changes mark their record dirty, and the store's writer
//! copies the current state.

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use tokio::sync::{Notify, mpsc};
use tokio::time::Instant;
use uuid::Uuid;

use crate::config::Config;
use crate::invitations::{Invitation, Invitations};
use crate::limits::{Action, Limits, TokenBucket};
use crate::protocol::{
    ClientMessage, EncryptedLocationEnvelope, EncryptedProfile, FriendPermissions,
    PROTOCOL_VERSION, RejectCode, ServerMessage,
};

pub type Outbox = mpsc::Sender<ServerMessage>;

/// A durable record that changed since it was last written to the database.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum DirtyKey {
    Identity(Uuid),
    /// The unordered pair, smaller ID first.
    Friendship(Uuid, Uuid),
    /// The identity and the key ID.
    LocationKey(Uuid, Uuid),
    /// The ID hash of a revoked identity (`Revocation`).
    Revocation([u8; 32]),
}

/// A location key with its certificate (docs/CRYPTOGRAPHY.md, "Location keys"): public, and
/// signed by its identity.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LocationKey {
    pub key_id: Uuid,
    /// Senders stop using the key at this time (ms since epoch).
    pub not_after: i64,
    /// X25519.
    pub public_key: [u8; 32],
    pub signature: [u8; 64],
}

/// Why `Hub::add_location_key` refused a certificate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LocationKeyError {
    /// No such identity, or one without keys.
    Unknown,
    RateLimited,
    /// `notAfter` has passed, or is further ahead than a certificate may reach.
    Lifetime,
    /// A key of low order, or not signed by the identity.
    Invalid,
    /// The key ID is in use for another certificate.
    Conflict,
}

/// Why `Hub::set_profiles` refused a request.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProfileError {
    /// No such identity.
    Unknown,
    RateLimited,
    /// More profiles than one request may carry.
    TooMany,
    /// A ciphertext that does not have the form of a profile, or a version that is no
    /// number a client can hold.
    Invalid,
}

/// A calendar day (UTC) as days since 1970-01-01. Activity is kept per day, not to the
/// second: enough to find abandoned identities, and less to learn from.
pub type Day = i32;

/// Today, in UTC.
pub fn today() -> Day {
    let days = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() / 86_400);
    Day::try_from(days).unwrap_or(Day::MAX)
}

/// An identity as stored: public keys, the global sharing switch and the last day it
/// signed in, nothing else.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdentityRecord {
    pub id: Uuid,
    pub keys: IdentityKeys,
    pub sharing: bool,
    pub active_on: Day,
}

/// One friendship with both sides' verification and permissions. `a < b`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FriendshipRecord {
    pub a: Uuid,
    pub b: Uuid,
    pub a_verified_b: bool,
    pub b_verified_a: bool,
    /// What `a` allows for `b`.
    pub a_permissions: Permissions,
    /// What `b` allows for `a`.
    pub b_permissions: Permissions,
}

/// What stays of a deleted identity: hashes of its ID and of its ID with its keys, so that
/// the ID can be registered again only with the same keys (docs/CRYPTOGRAPHY.md,
/// "Registration (first time)").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Tombstone {
    pub id_hash: [u8; 32],
    pub key_hash: [u8; 32],
}

/// What stays of a revoked identity, for good (docs/CRYPTOGRAPHY.md, "Revoking an
/// identity"): a hash of its ID, and its signature over the revocation, which its friends
/// check against the key they pinned.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Revocation {
    pub id_hash: [u8; 32],
    pub signature: [u8; 64],
}

pub fn revoked_id_hash(id: Uuid) -> [u8; 32] {
    Sha256::new()
        .chain_update(b"event-map/revoked-id/v1\0")
        .chain_update(id.as_bytes())
        .finalize()
        .into()
}

/// Why a revocation was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RevokeError {
    /// No identity with this ID was ever here with these keys. One answer for an unknown
    /// ID and for other keys, so it confirms nothing about an ID.
    Unknown,
}

fn tombstone_id_hash(id: Uuid) -> [u8; 32] {
    Sha256::new()
        .chain_update(b"event-map/tombstone-id/v1\0")
        .chain_update(id.as_bytes())
        .finalize()
        .into()
}

impl Tombstone {
    /// The key hash covers both keys, so that an ID comes back only as the same identity.
    pub fn new(id: Uuid, keys: &IdentityKeys) -> Self {
        Self {
            id_hash: tombstone_id_hash(id),
            key_hash: Sha256::new()
                .chain_update(b"event-map/tombstone-key/v2\0")
                .chain_update(id.as_bytes())
                .chain_update(keys.signing)
                .chain_update(keys.encryption)
                .finalize()
                .into(),
        }
    }

    /// Tombstones written before the hash covered both keys: the signing key only.
    fn signing_key_hash(id: Uuid, keys: &IdentityKeys) -> [u8; 32] {
        Sha256::new()
            .chain_update(b"event-map/tombstone-key/v1\0")
            .chain_update(id.as_bytes())
            .chain_update(keys.signing)
            .finalize()
            .into()
    }

    /// Whether a stored key hash is the one of this ID with these keys.
    pub fn is_of(key_hash: &[u8; 32], id: Uuid, keys: &IdentityKeys) -> bool {
        *key_hash == Self::new(id, keys).key_hash || *key_hash == Self::signing_key_hash(id, keys)
    }
}

/// The state a dirty key must have in the database.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Record {
    Identity(IdentityRecord),
    Friendship(FriendshipRecord),
    /// The friendship ended: delete it.
    NoFriendship(Uuid, Uuid),
    /// The identity was deleted; its friendships and location keys go with it, its
    /// tombstone stays.
    NoIdentity(Uuid, Option<Tombstone>),
    /// A location key of the identity.
    LocationKey(Uuid, LocationKey),
    /// The location key (identity, key ID) expired or was replaced: delete it.
    NoLocationKey(Uuid, Uuid),
    /// An identity was revoked: kept for good.
    Revocation(Revocation),
}

/// Durable state loaded at startup.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Snapshot {
    pub identities: Vec<IdentityRecord>,
    pub friendships: Vec<FriendshipRecord>,
    pub tombstones: Vec<Tombstone>,
    /// Each with its identity.
    pub location_keys: Vec<(Uuid, LocationKey)>,
    pub revocations: Vec<Revocation>,
}

struct Persistence {
    dirty: HashSet<DirtyKey>,
    notify: Arc<Notify>,
}

/// One direction of a friendship, as set by its owner (SPEC.md §11).
pub type Permissions = FriendPermissions;

struct AuthSession {
    identity_id: Uuid,
    expires_at: Instant,
    /// Refreshed on use; the session ends early when this passes.
    idle_until: Instant,
}

impl AuthSession {
    fn valid(&self, now: Instant) -> bool {
        self.expires_at > now && self.idle_until > now
    }
}

/// An identity's public keys (docs/CRYPTOGRAPHY.md, "Public identity bundle").
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdentityKeys {
    /// Ed25519.
    pub signing: [u8; 32],
    /// X25519.
    pub encryption: [u8; 32],
}

struct Challenge {
    nonce: [u8; 32],
    expires_at: Instant,
}

/// Why a registration failed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RegisterError {
    /// The identity ID is taken.
    Exists,
    /// The identity was revoked: its ID is never registered again.
    Revoked,
    /// `Config::max_identities` reached.
    Full,
}

/// Sessions are stored by the hash of their token, so a memory dump does not reveal
/// usable tokens.
fn token_hash(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

/// How an invitation is named when redeemed.
#[derive(Debug, Clone, Copy)]
pub enum InvitationSecret<'a> {
    /// The 32-byte token of a QR code or link.
    Token([u8; 32]),
    /// The short code, typed in.
    Code(&'a str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum InvitationError {
    /// Unknown, expired, already used, or not one's own to see.
    NotFound,
    /// Inviting oneself.
    OwnInvitation,
    AlreadyFriends,
    /// Another open invitation has this token hash. A client that draws its token at random
    /// never meets this; one that copies someone else's token must not take it over.
    TokenInUse,
    RateLimited,
    /// Too many open invitations on the server, or an identity without keys.
    Unavailable,
    /// New friendships have ended for this event (`INVITATIONS_CLOSED`, SPEC.md §19 "Event
    /// shutdown").
    Closed,
}

/// An invitation as one participant sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InvitationView {
    pub id: Uuid,
    pub inviter: Uuid,
    /// The other participant and their keys, once known (to the inviter after redemption).
    pub peer: Option<(Uuid, IdentityKeys)>,
    pub confirmed_by_me: bool,
    pub confirmed_by_peer: bool,
    pub completed: bool,
    pub expires_in: std::time::Duration,
}

/// A newly created invitation. The code is returned once.
#[derive(Debug, Clone)]
pub struct CreatedInvitation {
    pub id: Uuid,
    pub code: String,
    pub expires_in: std::time::Duration,
}

/// A friend as one side sees them.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FriendRecord {
    pub id: Uuid,
    pub keys: IdentityKeys,
    pub verified_by_me: bool,
    pub verified_by_them: bool,
    /// The viewer's settings for this friend.
    pub permissions: Permissions,
    /// The friend's location keys that have not expired; empty unless both sides verified
    /// each other.
    pub location_keys: Vec<LocationKey>,
    /// The friend's profile for the viewer; None unless both sides verified each other.
    pub profile: Option<EncryptedProfile>,
    /// The version of the viewer's profile held for this friend.
    pub my_profile_version: Option<u64>,
}

/// Crockford's base32 alphabet: no I, L, O or U, so codes are easy to read aloud and type.
const CODE_ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/// 40 random bits as 8 characters.
fn new_code() -> String {
    let bits = rand::random::<u64>() & ((1 << 40) - 1);
    (0..8)
        .rev()
        .map(|i| char::from(CODE_ALPHABET[((bits >> (i * 5)) & 31) as usize]))
        .collect()
}

/// Accepts what people type: lower case, spaces, dashes, and O/I/L for 0/1.
pub fn normalize_code(input: &str) -> String {
    input
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_uppercase() {
            'O' => '0',
            'I' | 'L' => '1',
            other => other,
        })
        .collect()
}

/// The sign-in session a connection was opened with (the hash of its token).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SessionKey([u8; 32]);

/// One WebSocket connection, keyed by a connection ID that only the server uses.
struct LiveSession {
    /// The app session the client announced in `hello` (docs/CRYPTOGRAPHY.md, "Replay
    /// protection"): chosen by the client, so the server has no input to the recipients'
    /// replay rule. Its envelopes must carry it.
    session_id: Uuid,
    outbox: Outbox,
    /// The sign-in session it belongs to: when that ends (sign-out, expiry, revocation), the
    /// connection is closed (docs/CRYPTOGRAPHY.md, "Sessions").
    /// None only for connections made directly in tests.
    auth: Option<SessionKey>,
    last_seen: Instant,
    /// Last sequence number per recipient (one update has one envelope per recipient).
    sequences: HashMap<Uuid, u32>,
    bucket: TokenBucket,
}

struct IdentityState {
    /// None for development identities (`dev-auth`), which cannot sign in.
    keys: Option<IdentityKeys>,
    sessions: HashMap<Uuid, LiveSession>,
    sharing: bool,
    /// Presence as announced to friends.
    online: bool,
    last_seen: Instant,
    /// The last day the identity signed in or used a session.
    active_on: Day,
    /// Messages over all its connections.
    bucket: Option<TokenBucket>,
    /// Its location-key certificates (docs/CRYPTOGRAPHY.md, "Location keys").
    location_keys: Vec<LocationKey>,
    /// New location keys.
    location_key_bucket: Option<TokenBucket>,
    /// `PUT /profiles` requests.
    profile_bucket: Option<TokenBucket>,
}

#[derive(Default)]
struct Inner {
    identities: HashMap<Uuid, IdentityState>,
    auth: HashMap<[u8; 32], AuthSession>,
    challenges: HashMap<Uuid, Challenge>,
    invitations: Invitations,
    /// Per identity, for creating invitations.
    invite_buckets: HashMap<Uuid, TokenBucket>,
    /// Per identity, for redemptions.
    redeem_buckets: HashMap<Uuid, TokenBucket>,
    /// Global, for short-code redemptions.
    code_bucket: Option<TokenBucket>,
    /// Unordered pair (smaller ID first) → key-verified (by both sides).
    friendships: HashMap<(Uuid, Uuid), bool>,
    /// (verifier, friend): the verifier checked the friend's key in person (QR scan or
    /// safety number).
    verifications: HashSet<(Uuid, Uuid)>,
    /// (owner, friend) → the owner's settings for that friend.
    permissions: HashMap<(Uuid, Uuid), Permissions>,
    /// (sender, recipient) → the held last known position.
    held: HashMap<(Uuid, Uuid), EncryptedLocationEnvelope>,
    /// (sender, recipient) → the sender's profile, sealed for the recipient. In memory
    /// only, like held positions (docs/CRYPTOGRAPHY.md, "Profile").
    profiles: HashMap<(Uuid, Uuid), EncryptedProfile>,
    /// Deleted identities: ID hash → key hash (see `Tombstone`).
    tombstones: HashMap<[u8; 32], [u8; 32]>,
    /// Revoked identities: ID hash → signature (see `Revocation`).
    revocations: HashMap<[u8; 32], [u8; 64]>,
    /// None without a database.
    persistence: Option<Persistence>,
    /// Per identity, WebSockets that have not said `hello` yet (see `Handshake`).
    handshakes: HashMap<Uuid, usize>,
}

pub struct Hub {
    config: Config,
    inner: Mutex<Inner>,
    limits: Limits,
    /// Open WebSocket connections (see `ConnectionSlot`).
    connections: AtomicUsize,
}

/// One of `Config::max_connections`, held while a WebSocket is open.
pub struct ConnectionSlot(Arc<Hub>);

impl Drop for ConnectionSlot {
    fn drop(&mut self) {
        self.0.connections.fetch_sub(1, Ordering::Relaxed);
    }
}

/// A WebSocket of `identity` that has not said `hello` yet. Counted against the identity's
/// `max_connections_per_identity` separately from its live connections: `connect` makes room
/// for a new connection by closing the oldest, which a socket that never says `hello` would
/// escape, so without this one identity could hold every `ConnectionSlot` (review of
/// 2026-12-19, S1).
pub struct Handshake {
    hub: Arc<Hub>,
    identity: Uuid,
}

impl Drop for Handshake {
    fn drop(&mut self) {
        let mut inner = self.hub.lock();
        if let Some(count) = inner.handshakes.get_mut(&self.identity) {
            *count -= 1;
            if *count == 0 {
                inner.handshakes.remove(&self.identity);
            }
        }
    }
}

fn pair(a: Uuid, b: Uuid) -> (Uuid, Uuid) {
    if a < b { (a, b) } else { (b, a) }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

fn duration_ms(duration: std::time::Duration) -> i64 {
    i64::try_from(duration.as_millis()).unwrap_or(i64::MAX)
}

/// The start of the simulator's unencrypted development payload, `{"format":"dev-`, in
/// base64url (15 bytes, so it encodes the same whatever follows). See
/// `packages/simulator/src/dev-payload.ts`.
const DEV_PAYLOAD_PREFIX: &str = "eyJmb3JtYXQiOiJkZXYt";

/// Whether this build refuses the development payload: every build without `dev-auth`, so
/// that a simulator build deployed by mistake cannot relay plaintext positions
/// (docs/HARDENING.md, "Release checks").
const REFUSES_DEV_PAYLOAD: bool = cfg!(not(feature = "dev-auth"));

/// The `ciphertext` of every location envelope is 161 bytes (docs/CRYPTOGRAPHY.md,
/// "Location envelope"): 215 characters of base64url.
const ENVELOPE_CIPHERTEXT_CHARS: usize = 215;

fn is_base64url(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// The `ciphertext` of every profile is 276 bytes (docs/CRYPTOGRAPHY.md, "Profile"): 368
/// characters of base64url.
const PROFILE_CIPHERTEXT_CHARS: usize = 368;

/// The highest `profileVersion` taken: more changes than anyone makes. The app continues a
/// lost counter only up to it (`MAX_BELIEVED_VERSION` in `profile-sharing.ts`), so a higher
/// version held here would freeze its profile (review of 2026-12-20, S11).
pub const MAX_PROFILE_VERSION: u64 = 1 << 40;

/// Whether `profile` has the form of a profile: the server cannot tell more.
pub fn is_profile(profile: &EncryptedProfile) -> bool {
    profile.ciphertext.len() == PROFILE_CIPHERTEXT_CHARS
        && is_base64url(&profile.ciphertext)
        && profile.profile_version <= MAX_PROFILE_VERSION
}

/// Whether `ciphertext` has the form of a location envelope's: the server cannot tell more.
/// Anything else would be a channel for other data through the relay. A `dev-auth` build
/// also takes the development payload, of any length.
fn is_envelope_ciphertext(ciphertext: &str) -> bool {
    if !is_base64url(ciphertext) {
        return false;
    }
    if ciphertext.starts_with(DEV_PAYLOAD_PREFIX) {
        return !REFUSES_DEV_PAYLOAD;
    }
    ciphertext.len() == ENVELOPE_CIPHERTEXT_CHARS
}

impl Inner {
    fn mark(&mut self, key: DirtyKey) {
        if let Some(persistence) = &mut self.persistence {
            persistence.dirty.insert(key);
            persistence.notify.notify_one();
        }
    }

    fn mark_friendship(&mut self, a: Uuid, b: Uuid) {
        let (a, b) = pair(a, b);
        self.mark(DirtyKey::Friendship(a, b));
    }

    /// The current state of a key, or None when it is not stored at all (identities
    /// without keys, from `dev-auth` and tests, and their friendships).
    fn record(&self, key: DirtyKey) -> Option<Record> {
        let registered = |id: &Uuid| self.identities.get(id).and_then(|s| s.keys).is_some();
        match key {
            DirtyKey::Revocation(id_hash) => {
                let signature = *self.revocations.get(&id_hash)?;
                Some(Record::Revocation(Revocation { id_hash, signature }))
            }
            DirtyKey::Identity(id) => {
                let Some(state) = self.identities.get(&id) else {
                    let id_hash = tombstone_id_hash(id);
                    let tombstone = self
                        .tombstones
                        .get(&id_hash)
                        .map(|&key_hash| Tombstone { id_hash, key_hash });
                    return Some(Record::NoIdentity(id, tombstone));
                };
                Some(Record::Identity(IdentityRecord {
                    id,
                    keys: state.keys?,
                    sharing: state.sharing,
                    active_on: state.active_on,
                }))
            }
            DirtyKey::Friendship(a, b) => {
                if !registered(&a) || !registered(&b) {
                    return None;
                }
                if !self.friendships.contains_key(&(a, b)) {
                    return Some(Record::NoFriendship(a, b));
                }
                let permissions = |owner, friend| {
                    self.permissions
                        .get(&(owner, friend))
                        .copied()
                        .unwrap_or(Permissions::DEFAULT)
                };
                Some(Record::Friendship(FriendshipRecord {
                    a,
                    b,
                    a_verified_b: self.verifications.contains(&(a, b)),
                    b_verified_a: self.verifications.contains(&(b, a)),
                    a_permissions: permissions(a, b),
                    b_permissions: permissions(b, a),
                }))
            }
            DirtyKey::LocationKey(id, key_id) => {
                let Some(state) = self.identities.get(&id) else {
                    // Deleted with its identity.
                    return Some(Record::NoLocationKey(id, key_id));
                };
                state.keys?;
                Some(
                    state
                        .location_keys
                        .iter()
                        .find(|key| key.key_id == key_id)
                        .map_or(Record::NoLocationKey(id, key_id), |&key| {
                            Record::LocationKey(id, key)
                        }),
                )
            }
        }
    }

    /// Removes a friendship with its verifications and permissions, and tells both sides
    /// what they can no longer see.
    /// Records that the identity was used today; stored once per day.
    fn touch(&mut self, id: Uuid, today: Day) {
        if let Some(state) = self.identities.get_mut(&id)
            && state.active_on < today
        {
            state.active_on = today;
            self.mark(DirtyKey::Identity(id));
        }
    }

    /// Closes connections whose sign-in session has ended: dropping a session's outbox ends
    /// its socket.
    fn close_signed_out(&mut self, now: Instant) {
        let auth = &self.auth;
        for state in self.identities.values_mut() {
            let before = state.sessions.len();
            state.sessions.retain(|_, session| {
                session
                    .auth
                    .is_none_or(|key| auth.get(&key.0).is_some_and(|a| a.valid(now)))
            });
            if state.sessions.len() < before {
                // Presence ends after the TTL, as for a lost connection.
                state.last_seen = now;
            }
        }
    }

    /// See `Hub::delete_identity`.
    fn delete_identity(&mut self, id: Uuid) -> bool {
        if !self.identities.contains_key(&id) {
            return false;
        }
        for friend in self.friends_of(id) {
            self.end_friendship(id, friend);
        }
        self.held
            .retain(|&(sender, recipient), _| sender != id && recipient != id);
        self.invitations.remove_of(id, |_| true);
        self.auth.retain(|_, session| session.identity_id != id);
        self.invite_buckets.remove(&id);
        self.redeem_buckets.remove(&id);
        // Dropping the state drops its connections' outboxes, which closes the sockets.
        if let Some(keys) = self.identities.remove(&id).and_then(|state| state.keys) {
            let tombstone = Tombstone::new(id, &keys);
            self.tombstones
                .insert(tombstone.id_hash, tombstone.key_hash);
        }
        self.mark(DirtyKey::Identity(id));
        true
    }

    fn end_friendship(&mut self, a: Uuid, b: Uuid) -> bool {
        let before = self.visibility(a, b);
        if self.friendships.remove(&pair(a, b)).is_none() {
            return false;
        }
        for (x, y) in [(a, b), (b, a)] {
            self.permissions.remove(&(x, y));
            self.verifications.remove(&(x, y));
            self.profiles.remove(&(x, y));
        }
        self.mark_friendship(a, b);
        self.announce_changes(a, b, before);
        // `announce_changes` told only a side that could see the other. Both sides hear that
        // the friendship ended: it is what makes a friend's app load its friend list and ask
        // about a revocation (docs/CRYPTOGRAPHY.md, "Revoking an identity"; review of
        // 2026-12-20, S8). The friend list shows the end anyway.
        for ((sender, recipient), was_visible) in [(a, b), (b, a)].into_iter().zip(before) {
            if !was_visible {
                self.send(
                    recipient,
                    &ServerMessage::SharingStopped {
                        identity_id: sender,
                    },
                );
            }
        }
        true
    }

    /// Authorization conditions 1–3 of SPEC.md §11 (4–6 are checked by the caller).
    /// Whether `recipient` may see `sender`'s positions and presence: the sender shares at
    /// all (the global switch), and both sides' settings for the friendship allow it.
    fn may_see(&self, sender: Uuid, recipient: Uuid) -> bool {
        self.identities.get(&sender).is_some_and(|s| s.sharing)
            && self
                .friendships
                .get(&pair(sender, recipient))
                .copied()
                .unwrap_or(false)
            && self
                .permissions
                .get(&(sender, recipient))
                .is_some_and(|p| p.share_my_location)
            && self
                .permissions
                .get(&(recipient, sender))
                .is_some_and(|p| p.allow_viewing_their_location)
    }

    /// Friends who may see this identity.
    fn viewers(&self, identity: Uuid) -> Vec<Uuid> {
        self.friendships
            .keys()
            .filter_map(|&(a, b)| match identity {
                id if id == a => Some(b),
                id if id == b => Some(a),
                _ => None,
            })
            .filter(|&friend| self.may_see(identity, friend))
            .collect()
    }

    /// Friends who verified the identity's key and whose key it verified: who gets its
    /// location keys.
    fn verified_friends_of(&self, identity: Uuid) -> Vec<Uuid> {
        self.friendships
            .iter()
            .filter(|&(_, &verified)| verified)
            .filter_map(|(&(a, b), _)| match identity {
                id if id == a => Some(b),
                id if id == b => Some(a),
                _ => None,
            })
            .collect()
    }

    fn friends_of(&self, identity: Uuid) -> Vec<Uuid> {
        self.friendships
            .keys()
            .filter_map(|&(a, b)| match identity {
                id if id == a => Some(b),
                id if id == b => Some(a),
                _ => None,
            })
            .collect()
    }

    fn visibility(&self, a: Uuid, b: Uuid) -> [bool; 2] {
        [self.may_see(a, b), self.may_see(b, a)]
    }

    /// After a change to the pair: announces presence where one became visible to the
    /// other, and stops delivery (deleting held positions) where one no longer is.
    fn announce_changes(&mut self, a: Uuid, b: Uuid, before: [bool; 2]) {
        for ((sender, recipient), was_visible) in [(a, b), (b, a)].into_iter().zip(before) {
            let visible = self.may_see(sender, recipient);
            if !was_visible && visible {
                self.reveal(sender, recipient);
            } else if was_visible && !visible {
                self.hide(sender, recipient);
            }
        }
    }

    /// `sender` became visible to `recipient`: tells it whether the sender is online.
    fn reveal(&mut self, sender: Uuid, recipient: Uuid) {
        if self.identities.get(&sender).is_some_and(|s| s.online) {
            self.send(
                recipient,
                &ServerMessage::Presence {
                    identity_id: sender,
                    online: true,
                },
            );
        }
    }

    /// `sender` is no longer visible to `recipient`: deletes the held position and tells it
    /// that sharing stopped and, so it does not keep showing the sender as online, that the
    /// sender is offline.
    fn hide(&mut self, sender: Uuid, recipient: Uuid) {
        self.held.remove(&(sender, recipient));
        self.send(
            recipient,
            &ServerMessage::SharingStopped {
                identity_id: sender,
            },
        );
        if self.identities.get(&sender).is_some_and(|s| s.online) {
            self.send(
                recipient,
                &ServerMessage::Presence {
                    identity_id: sender,
                    online: false,
                },
            );
        }
    }

    /// Creates a friendship with full permissions in both directions; keeps an existing one
    /// as it is (each side's permissions stay), only adding verifications.
    fn befriend(&mut self, a: Uuid, b: Uuid, a_verified_b: bool, b_verified_a: bool) -> bool {
        if a == b || !self.identities.contains_key(&a) || !self.identities.contains_key(&b) {
            return false;
        }
        let before = self.visibility(a, b);
        if let std::collections::hash_map::Entry::Vacant(entry) = self.friendships.entry(pair(a, b))
        {
            entry.insert(false);
            self.permissions.insert((a, b), Permissions::DEFAULT);
            self.permissions.insert((b, a), Permissions::DEFAULT);
        }
        if a_verified_b {
            self.verifications.insert((a, b));
        }
        if b_verified_a {
            self.verifications.insert((b, a));
        }
        let verified = self.verifications.contains(&(a, b)) && self.verifications.contains(&(b, a));
        self.friendships.insert(pair(a, b), verified);
        self.mark_friendship(a, b);
        self.announce_changes(a, b, before);
        true
    }

    fn invite_allowed(&mut self, config: &Config, identity: Uuid) -> bool {
        let now = Instant::now();
        self.invite_buckets
            .entry(identity)
            .or_insert_with(|| TokenBucket::full(config.invite_burst, now))
            .take(config.invite_rate_per_second, config.invite_burst, now)
    }

    fn redeem_allowed(&mut self, config: &Config, identity: Uuid, by_code: bool) -> bool {
        let now = Instant::now();
        let own = self
            .redeem_buckets
            .entry(identity)
            .or_insert_with(|| TokenBucket::full(config.redeem_burst, now))
            .take(config.redeem_rate_per_second, config.redeem_burst, now);
        own && (!by_code
            || self
                .code_bucket
                .get_or_insert_with(|| TokenBucket::full(config.code_redeem_burst, now))
                .take(
                    config.code_redeem_rate_per_second,
                    config.code_redeem_burst,
                    now,
                ))
    }

    fn invitation_view(&self, id: Uuid, viewer: Uuid) -> Option<InvitationView> {
        let invitation = self.invitations.get(id)?;
        let now = Instant::now();
        if invitation.expires_at <= now {
            return None;
        }
        let peer = if viewer == invitation.inviter {
            // The inviter learns who redeemed only once they accepted: opening a link must not
            // reveal the opener's identity to whoever sent it (SPEC.md §10).
            invitation
                .redeemer
                .filter(|redeemer| invitation.confirmations.contains_key(redeemer))
        } else if invitation.redeemer == Some(viewer) {
            Some(invitation.inviter)
        } else {
            return None;
        };
        Some(InvitationView {
            id,
            inviter: invitation.inviter,
            peer: peer.and_then(|peer| Some((peer, self.identities.get(&peer)?.keys?))),
            confirmed_by_me: invitation.confirmations.contains_key(&viewer),
            confirmed_by_peer: peer.is_some_and(|p| invitation.confirmations.contains_key(&p)),
            completed: invitation.completed,
            expires_in: invitation.expires_at - now,
        })
    }

    /// Queues a message for every connected device of an identity. Devices that cannot
    /// keep up are disconnected rather than buffered without limit.
    fn send(&mut self, identity: Uuid, message: &ServerMessage) {
        let Some(state) = self.identities.get_mut(&identity) else {
            return;
        };
        state
            .sessions
            .retain(|_, session| session.outbox.try_send(message.clone()).is_ok());
    }
}

impl Hub {
    /// Memory only: everything is lost when the server stops.
    pub fn new(config: Config) -> Self {
        Self {
            config,
            inner: Mutex::new(Inner::default()),
            limits: Limits::new(),
            connections: AtomicUsize::new(0),
        }
    }

    /// Starts from the stored state and records changes for the store's writer, which
    /// waits on the returned signal.
    pub fn with_snapshot(config: Config, snapshot: Snapshot) -> (Self, Arc<Notify>) {
        let notify = Arc::new(Notify::new());
        let mut inner = Inner {
            persistence: Some(Persistence {
                dirty: HashSet::new(),
                notify: Arc::clone(&notify),
            }),
            ..Inner::default()
        };
        for identity in snapshot.identities {
            inner.identities.insert(
                identity.id,
                IdentityState {
                    keys: Some(identity.keys),
                    sessions: HashMap::new(),
                    sharing: identity.sharing,
                    online: false,
                    last_seen: Instant::now(),
                    active_on: identity.active_on,
                    bucket: None,
                    location_keys: Vec::new(),
                    location_key_bucket: None,
                    profile_bucket: None,
                },
            );
        }
        for (id, key) in snapshot.location_keys {
            if let Some(state) = inner.identities.get_mut(&id) {
                state.location_keys.push(key);
            }
        }
        for tombstone in snapshot.tombstones {
            inner
                .tombstones
                .insert(tombstone.id_hash, tombstone.key_hash);
        }
        for revocation in snapshot.revocations {
            inner
                .revocations
                .insert(revocation.id_hash, revocation.signature);
        }
        for f in snapshot.friendships {
            if !inner.identities.contains_key(&f.a) || !inner.identities.contains_key(&f.b) {
                continue;
            }
            let key = pair(f.a, f.b);
            inner
                .friendships
                .insert(key, f.a_verified_b && f.b_verified_a);
            if f.a_verified_b {
                inner.verifications.insert((f.a, f.b));
            }
            if f.b_verified_a {
                inner.verifications.insert((f.b, f.a));
            }
            inner.permissions.insert((f.a, f.b), f.a_permissions);
            inner.permissions.insert((f.b, f.a), f.b_permissions);
        }
        // A revoked ID never comes back. A relay without revocations (before migration 0005)
        // could have registered it again, which an upgrade then loads as a live identity:
        // delete it as a revocation would have (review of 2026-12-20, S9).
        let revived: Vec<Uuid> = inner
            .identities
            .keys()
            .copied()
            .filter(|&id| inner.revocations.contains_key(&revoked_id_hash(id)))
            .collect();
        for id in revived {
            inner.delete_identity(id);
        }
        let hub = Self {
            config,
            inner: Mutex::new(inner),
            limits: Limits::new(),
            connections: AtomicUsize::new(0),
        };
        (hub, notify)
    }

    /// Takes the changed records, identities first (the others refer to them).
    pub fn take_dirty(&self) -> Vec<(DirtyKey, Option<Record>)> {
        let mut inner = self.lock();
        let Some(persistence) = &mut inner.persistence else {
            return Vec::new();
        };
        let mut keys: Vec<DirtyKey> = persistence.dirty.drain().collect();
        keys.sort_by_key(|key| !matches!(key, DirtyKey::Identity(..)));
        keys.into_iter()
            .map(|key| (key, inner.record(key)))
            .collect()
    }

    /// Puts keys back after a failed write; the writer tries again.
    pub fn mark_dirty(&self, keys: impl IntoIterator<Item = DirtyKey>) {
        let mut inner = self.lock();
        for key in keys {
            inner.mark(key);
        }
    }

    /// Changes not yet written to the database.
    pub fn dirty_count(&self) -> usize {
        self.lock()
            .persistence
            .as_ref()
            .map_or(0, |p| p.dirty.len())
    }

    /// Takes one of the `max_connections` slots for a WebSocket, or None when all are taken.
    pub fn connection_slot(self: &Arc<Self>) -> Option<ConnectionSlot> {
        // Taken first and given back when over, so two at once cannot both slip past the
        // check. The slot's drop gives it back otherwise.
        let slot = ConnectionSlot(Arc::clone(self));
        let open = self.connections.fetch_add(1, Ordering::Relaxed);
        (open < self.config.max_connections).then_some(slot)
    }

    /// Counts a socket of `identity` until it says `hello`, or None when the identity already
    /// has `max_connections_per_identity` such sockets.
    pub fn handshake(self: &Arc<Self>, identity: Uuid) -> Option<Handshake> {
        let mut inner = self.lock();
        let count = inner.handshakes.entry(identity).or_insert(0);
        if *count >= self.config.max_connections_per_identity.max(1) {
            return None;
        }
        *count += 1;
        Some(Handshake {
            hub: Arc::clone(self),
            identity,
        })
    }

    pub fn config(&self) -> &Config {
        &self.config
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        // A panic while holding the lock leaves no partial state worth refusing.
        self.inner
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    // ------------------------------------------------------------ identities and friends
    //
    // Identities without keys come from tests and the `dev-auth` routes; real ones register
    // with their keys (`auth`).

    pub fn create_identity(&self) -> Uuid {
        let id = Uuid::new_v4();
        self.ensure_identity(id);
        id
    }

    /// Creates the identity unless it exists. Returns false if it existed already.
    ///
    /// Identities without keys are never stored, so development clients recreate theirs
    /// with this after a server restart.
    pub fn ensure_identity(&self, id: Uuid) -> bool {
        self.insert_identity(id, None)
    }

    fn insert_identity(&self, id: Uuid, keys: Option<IdentityKeys>) -> bool {
        let mut inner = self.lock();
        if inner.identities.contains_key(&id) {
            return false;
        }
        // A revoked ID never comes back, with any key.
        if inner.revocations.contains_key(&revoked_id_hash(id)) {
            return false;
        }
        // A deleted ID comes back only with its own keys.
        if let Some(keys) = &keys
            && inner
                .tombstones
                .get(&tombstone_id_hash(id))
                .is_some_and(|key_hash| !Tombstone::is_of(key_hash, id, keys))
        {
            return false;
        }
        inner.identities.insert(
            id,
            IdentityState {
                keys,
                sessions: HashMap::new(),
                // SPEC.md §11: sharing is active by default once a friendship exists.
                sharing: true,
                online: false,
                last_seen: Instant::now(),
                active_on: today(),
                bucket: None,
                location_keys: Vec::new(),
                location_key_bucket: None,
                profile_bucket: None,
            },
        );
        inner.mark(DirtyKey::Identity(id));
        true
    }

    /// Registers an identity with its public keys (after the caller checked the proof of
    /// possession, see `auth`).
    pub fn register_identity(&self, id: Uuid, keys: IdentityKeys) -> Result<(), RegisterError> {
        {
            let inner = self.lock();
            if inner.revocations.contains_key(&revoked_id_hash(id)) {
                return Err(RegisterError::Revoked);
            }
            if inner.identities.len() >= self.config.max_identities {
                return Err(RegisterError::Full);
            }
        }
        if self.insert_identity(id, Some(keys)) {
            Ok(())
        } else {
            Err(RegisterError::Exists)
        }
    }

    /// The registered public keys of an identity.
    pub fn identity_keys(&self, id: Uuid) -> Option<IdentityKeys> {
        self.lock().identities.get(&id)?.keys
    }

    /// Rate limits for a request from `client` (`limits::client_address`).
    pub fn admit_request(&self, client: Option<std::net::IpAddr>, action: Action) -> bool {
        self.limits.admit(&self.config, client, action)
    }

    /// Rate limit for a new session of an identity whose signature was checked.
    pub fn admit_session(&self, identity_id: Uuid) -> bool {
        self.limits.admit_session(&self.config, identity_id)
    }

    /// Whether a challenge requested for `identity_id` counts as a sign-in (see
    /// `Action::SignIn`): the identity exists and has sign-in challenges left.
    pub fn sign_in_challenge(&self, identity_id: Uuid) -> bool {
        self.lock()
            .identities
            .get(&identity_id)
            .is_some_and(|state| state.keys.is_some())
            && self
                .limits
                .admit_sign_in_challenge(&self.config, identity_id)
    }

    /// The rate limiters (for tests).
    pub fn limits(&self) -> &Limits {
        &self.limits
    }

    /// A new single-use challenge: its ID, nonce and lifetime. None when too many are open.
    pub fn create_challenge(&self) -> Option<(Uuid, [u8; 32])> {
        let mut inner = self.lock();
        if inner.challenges.len() >= self.config.max_open_challenges {
            return None;
        }
        let id = Uuid::new_v4();
        let nonce = rand::random::<[u8; 32]>();
        inner.challenges.insert(
            id,
            Challenge {
                nonce,
                expires_at: Instant::now() + self.config.challenge_lifetime,
            },
        );
        Some((id, nonce))
    }

    /// Consumes a challenge (whatever the outcome of the attempt) and returns its nonce if
    /// it was still valid.
    pub fn take_challenge(&self, id: Uuid) -> Option<[u8; 32]> {
        let challenge = self.lock().challenges.remove(&id)?;
        (challenge.expires_at > Instant::now()).then_some(challenge.nonce)
    }

    /// Issues an authentication session token for an existing identity.
    pub fn issue_session(&self, identity_id: Uuid) -> Option<String> {
        let mut inner = self.lock();
        if !inner.identities.contains_key(&identity_id) {
            return None;
        }
        inner.touch(identity_id, today());
        let token = URL_SAFE_NO_PAD.encode(rand::random::<[u8; 32]>());
        let now = Instant::now();
        inner.auth.insert(
            token_hash(&token),
            AuthSession {
                identity_id,
                expires_at: now + self.config.session_lifetime,
                idle_until: now + self.config.session_idle_timeout,
            },
        );
        Some(token)
    }

    /// The identity a session token belongs to; using it keeps it from idling out.
    pub fn authenticate(&self, token: &str) -> Option<Uuid> {
        self.authenticate_session(token)
            .map(|(identity_id, _)| identity_id)
    }

    /// Like `authenticate`, with the session's key for `connect`, so that the connection
    /// can end with the session.
    pub fn authenticate_session(&self, token: &str) -> Option<(Uuid, SessionKey)> {
        let mut inner = self.lock();
        let key = token_hash(token);
        let session = inner.auth.get_mut(&key)?;
        let now = Instant::now();
        if !session.valid(now) {
            return None;
        }
        session.idle_until = now + self.config.session_idle_timeout;
        let identity_id = session.identity_id;
        inner.touch(identity_id, today());
        Some((identity_id, SessionKey(key)))
    }

    /// Ends a sign-in session (sign-out) and closes the connections opened with it.
    pub fn revoke_session(&self, token: &str) {
        let mut inner = self.lock();
        if inner.auth.remove(&token_hash(token)).is_some() {
            inner.close_signed_out(Instant::now());
        }
    }

    /// Creates a friendship with full permissions in both directions (development and tests;
    /// real ones come from invitations). Idempotent.
    pub fn befriend(&self, a: Uuid, b: Uuid, verified: bool) -> bool {
        self.lock().befriend(a, b, verified, verified)
    }

    /// Changes one direction of a friendship. Revoking takes effect at once (SPEC.md §11):
    /// delivery stops and held positions for the relationship are deleted.
    pub fn set_permissions(&self, owner: Uuid, friend: Uuid, permissions: Permissions) -> bool {
        let mut inner = self.lock();
        if !inner.friendships.contains_key(&pair(owner, friend)) {
            return false;
        }
        let before = inner.visibility(owner, friend);
        inner.permissions.insert((owner, friend), permissions);
        inner.mark_friendship(owner, friend);
        if permissions.share_only_while_active {
            inner.held.remove(&(owner, friend));
        }
        inner.announce_changes(owner, friend, before);
        true
    }

    // ------------------------------------------------------------ invitations and friends

    /// A new invitation from a registered identity. Replaces the inviter's unredeemed ones:
    /// regenerating an invitation invalidates the old QR code, link and short code.
    /// `token_hash`: SHA-256 of the token the client generated; the token itself reaches the
    /// server only when the invitation is redeemed.
    pub fn create_invitation(
        &self,
        inviter: Uuid,
        token_hash: [u8; 32],
    ) -> Result<CreatedInvitation, InvitationError> {
        if self.config.invitations_closed {
            return Err(InvitationError::Closed);
        }
        let mut inner = self.lock();
        if inner
            .identities
            .get(&inviter)
            .and_then(|s| s.keys)
            .is_none()
        {
            return Err(InvitationError::Unavailable);
        }
        if inner.invitations.pending_of(inviter) >= self.config.max_pending_invitations
            || !inner.invite_allowed(&self.config, inviter)
        {
            return Err(InvitationError::RateLimited);
        }
        // One unredeemed invitation per identity: a new one replaces it.
        inner
            .invitations
            .remove_of(inviter, |i| i.redeemer.is_none());
        if inner.invitations.by_token(&token_hash).is_some() {
            return Err(InvitationError::TokenInUse);
        }
        if inner.invitations.len() >= self.config.max_open_invitations {
            return Err(InvitationError::Unavailable);
        }
        let code = loop {
            let code = new_code();
            if !inner.invitations.code_taken(&code) {
                break code;
            }
        };
        let id = Uuid::new_v4();
        let expires_at = Instant::now() + self.config.invitation_lifetime;
        inner.invitations.insert(
            id,
            Invitation::new(inviter, token_hash, code.clone(), expires_at),
        );
        Ok(CreatedInvitation {
            id,
            code,
            expires_in: self.config.invitation_lifetime,
        })
    }

    /// Redeems an invitation: single use, it cannot be redeemed again afterwards. Returns
    /// the inviter's keys for the redeemer to check against the scanned fingerprint.
    pub fn redeem_invitation(
        &self,
        redeemer: Uuid,
        secret: InvitationSecret<'_>,
    ) -> Result<InvitationView, InvitationError> {
        if self.config.invitations_closed {
            return Err(InvitationError::Closed);
        }
        let mut inner = self.lock();
        if inner
            .identities
            .get(&redeemer)
            .and_then(|s| s.keys)
            .is_none()
        {
            return Err(InvitationError::Unavailable);
        }
        let by_code = matches!(secret, InvitationSecret::Code(_));
        if inner.invitations.pending_of(redeemer) >= self.config.max_pending_invitations
            || !inner.redeem_allowed(&self.config, redeemer, by_code)
        {
            return Err(InvitationError::RateLimited);
        }
        let now = Instant::now();
        let id = match secret {
            InvitationSecret::Token(token) => {
                inner.invitations.by_token(&Sha256::digest(token).into())
            }
            InvitationSecret::Code(code) => inner.invitations.by_code(&normalize_code(code)),
        };
        let Some((id, inviter)) = id
            .and_then(|id| inner.invitations.get(id).map(|i| (id, i)))
            .filter(|(_, i)| i.expires_at > now)
            .map(|(id, i)| (id, i.inviter))
        else {
            return Err(InvitationError::NotFound);
        };
        if inviter == redeemer {
            return Err(InvitationError::OwnInvitation);
        }
        // The invitation stays for whom it was meant: a friend who redeems it (by a forwarded
        // link, or a guessed code) must not be able to destroy it (review of 2026-12-19, S6).
        if inner.friendships.contains_key(&pair(inviter, redeemer)) {
            return Err(InvitationError::AlreadyFriends);
        }
        inner
            .invitations
            .redeem(id, redeemer, now + self.config.invitation_completion);
        inner
            .invitation_view(id, redeemer)
            .ok_or(InvitationError::NotFound)
    }

    /// An invitation, for its inviter or redeemer only.
    pub fn invitation(&self, viewer: Uuid, id: Uuid) -> Option<InvitationView> {
        self.lock().invitation_view(id, viewer)
    }

    /// One side accepts the friendship, saying whether it verified the other's key. When
    /// both accepted, the friendship exists; it is key-verified once both sides verified.
    pub fn confirm_invitation(
        &self,
        identity: Uuid,
        id: Uuid,
        key_verified: bool,
    ) -> Option<InvitationView> {
        let mut inner = self.lock();
        let view = inner.invitation_view(id, identity)?;
        let (peer, _) = view.peer?;
        if view.completed {
            return Some(view);
        }
        let invitation = inner.invitations.confirm(id, identity, key_verified)?;
        if invitation.completed {
            let mine = invitation.confirmations[&identity];
            let theirs = invitation.confirmations[&peer];
            inner.befriend(identity, peer, mine, theirs);
        }
        inner.invitation_view(id, identity)
    }

    /// Either side declines or withdraws an invitation that is not completed yet.
    pub fn cancel_invitation(&self, identity: Uuid, id: Uuid) -> bool {
        let mut inner = self.lock();
        let Some(view) = inner.invitation_view(id, identity) else {
            return false;
        };
        if !view.completed {
            inner.invitations.remove(id);
        }
        true
    }

    /// An identity's friends with their keys (development identities without keys left out).
    pub fn friends(&self, identity: Uuid) -> Vec<FriendRecord> {
        let inner = self.lock();
        let now_ms = now_ms();
        inner
            .friends_of(identity)
            .into_iter()
            .filter_map(|friend| {
                let state = inner.identities.get(&friend)?;
                let verified = inner.friendships.get(&pair(identity, friend)) == Some(&true);
                Some(FriendRecord {
                    id: friend,
                    keys: state.keys?,
                    // Kept only between friends verified in both directions.
                    profile: inner.profiles.get(&(friend, identity)).cloned(),
                    my_profile_version: inner
                        .profiles
                        .get(&(identity, friend))
                        .map(|profile| profile.profile_version),
                    location_keys: state
                        .location_keys
                        .iter()
                        .filter(|key| verified && key.not_after > now_ms)
                        .copied()
                        .collect(),
                    verified_by_me: inner.verifications.contains(&(identity, friend)),
                    verified_by_them: inner.verifications.contains(&(friend, identity)),
                    permissions: inner
                        .permissions
                        .get(&(identity, friend))
                        .copied()
                        .unwrap_or(Permissions::DEFAULT),
                })
            })
            .collect()
    }

    /// Stores a location-key certificate of the identity and hands it to its connected,
    /// verified friends. A certificate that is stored already changes nothing and costs
    /// nothing; a new one counts against the identity's limit and must be signed by the
    /// identity, for a usable key, and end within the time a certificate may reach.
    pub fn add_location_key(
        &self,
        identity: Uuid,
        key: LocationKey,
    ) -> Result<(), LocationKeyError> {
        let config = &self.config;
        let mut inner = self.lock();
        let now = Instant::now();
        let state = inner
            .identities
            .get_mut(&identity)
            .ok_or(LocationKeyError::Unknown)?;
        let signing_key = state.keys.ok_or(LocationKeyError::Unknown)?.signing;
        if let Some(stored) = state.location_keys.iter().find(|k| k.key_id == key.key_id) {
            return if *stored == key {
                Ok(())
            } else {
                Err(LocationKeyError::Conflict)
            };
        }
        if !state
            .location_key_bucket
            .get_or_insert_with(|| TokenBucket::full(config.location_key_burst, now))
            .take(
                config.location_key_rate_per_second,
                config.location_key_burst,
                now,
            )
        {
            return Err(LocationKeyError::RateLimited);
        }
        let now_ms = now_ms();
        if key.not_after <= now_ms
            || key.not_after - now_ms > duration_ms(config.location_key_max_ahead)
        {
            return Err(LocationKeyError::Lifetime);
        }
        if !crate::location_keys::verify(identity, &signing_key, &key) {
            return Err(LocationKeyError::Invalid);
        }
        let mut replaced = Vec::new();
        while state.location_keys.len() >= config.max_location_keys.max(1) {
            // The one that ends first: senders use the newest.
            let Some(first) = (0..state.location_keys.len())
                .min_by_key(|&index| state.location_keys[index].not_after)
            else {
                break;
            };
            replaced.push(state.location_keys.swap_remove(first).key_id);
        }
        state.location_keys.push(key);
        for key_id in replaced {
            inner.mark(DirtyKey::LocationKey(identity, key_id));
        }
        inner.mark(DirtyKey::LocationKey(identity, key.key_id));
        let message = ServerMessage::LocationKey {
            identity_id: identity,
            certificate: crate::location_keys::to_wire(&key),
        };
        for friend in inner.verified_friends_of(identity) {
            inner.send(friend, &message);
        }
        Ok(())
    }

    /// Keeps the sender's profile for each recipient who is a friend verified in both
    /// directions, and hands it to those who are connected. A profile for anyone else is
    /// dropped without a word, and so is one older than the one held. Returns how many
    /// were kept. Nothing is kept unless every profile has the form of one.
    pub fn set_profiles(
        &self,
        sender: Uuid,
        profiles: Vec<(Uuid, EncryptedProfile)>,
    ) -> Result<usize, ProfileError> {
        let config = &self.config;
        let mut inner = self.lock();
        let now = Instant::now();
        let state = inner
            .identities
            .get_mut(&sender)
            .ok_or(ProfileError::Unknown)?;
        if profiles.len() > config.max_profiles_per_request {
            return Err(ProfileError::TooMany);
        }
        if !profiles.iter().all(|(_, profile)| is_profile(profile)) {
            return Err(ProfileError::Invalid);
        }
        if !state
            .profile_bucket
            .get_or_insert_with(|| TokenBucket::full(config.profile_burst, now))
            .take(config.profile_rate_per_second, config.profile_burst, now)
        {
            return Err(ProfileError::RateLimited);
        }
        let mut kept = 0;
        for (recipient, profile) in profiles {
            if inner.friendships.get(&pair(sender, recipient)) != Some(&true) {
                continue;
            }
            let held = inner.profiles.get(&(sender, recipient));
            if held.is_some_and(|held| held.profile_version > profile.profile_version) {
                continue;
            }
            if held != Some(&profile) {
                inner.send(
                    recipient,
                    &ServerMessage::Profile {
                        identity_id: sender,
                        profile: profile.clone(),
                    },
                );
            }
            inner.profiles.insert((sender, recipient), profile);
            kept += 1;
        }
        Ok(kept)
    }

    /// The verifier compared the safety number with the friend in person.
    pub fn verify_friend(&self, verifier: Uuid, friend: Uuid) -> bool {
        let mut inner = self.lock();
        if !inner.friendships.contains_key(&pair(verifier, friend)) {
            return false;
        }
        inner.befriend(verifier, friend, true, false)
    }

    /// Ends a friendship. Delivery stops at once and held positions are deleted (SPEC.md
    /// §10, "Friendship management").
    pub fn unfriend(&self, identity: Uuid, friend: Uuid) -> bool {
        self.lock().end_friendship(identity, friend)
    }

    /// Deletes an identity for good, at its owner's request: its friendships end (friends
    /// are told at once, as when unfriended), held positions in both directions, open
    /// invitations, sign-in sessions and connections go, and so does its database row.
    pub fn delete_identity(&self, id: Uuid) -> bool {
        self.lock().delete_identity(id)
    }

    /// Revokes an identity for good (docs/CRYPTOGRAPHY.md, "Revoking an identity"). The
    /// caller verified `signature` over the revocation of this ID with these keys
    /// (`auth::revoke_message`).
    ///
    /// The identity is deleted as its owner would delete it, and the signature is kept, so
    /// that the ID is never registered again and friends can check the revocation. An
    /// identity that was deleted before is revoked too, when the keys are the ones its
    /// tombstone names. Revoking again with the same keys changes nothing and succeeds.
    pub fn revoke_identity(
        &self,
        id: Uuid,
        keys: &IdentityKeys,
        signature: [u8; 64],
    ) -> Result<(), RevokeError> {
        let mut inner = self.lock();
        let id_hash = revoked_id_hash(id);
        if let Some(&kept) = inner.revocations.get(&id_hash) {
            // The keys are gone with the identity: the signature kept says whose it was.
            let message = crate::auth::revoke_message(id, keys);
            if !crate::auth::verify(&keys.signing, &message, &kept) {
                return Err(RevokeError::Unknown);
            }
            // Revoked means gone, with any key: should the ID be live all the same, revoking
            // again deletes it (review of 2026-12-20, S9).
            inner.delete_identity(id);
            return Ok(());
        }
        match inner.identities.get(&id).map(|state| state.keys) {
            Some(registered) => {
                if registered != Some(*keys) {
                    return Err(RevokeError::Unknown);
                }
                inner.delete_identity(id);
            }
            None => {
                let deleted = inner.tombstones.get(&tombstone_id_hash(id));
                if !deleted.is_some_and(|key_hash| Tombstone::is_of(key_hash, id, keys)) {
                    return Err(RevokeError::Unknown);
                }
            }
        }
        inner.revocations.insert(id_hash, signature);
        inner.mark(DirtyKey::Revocation(id_hash));
        Ok(())
    }

    /// The revocations of those of `ids` that were revoked, each with the identity's
    /// signature. The recipient checks it against the key it pinned.
    pub fn revocations(&self, ids: &[Uuid]) -> Vec<(Uuid, [u8; 64])> {
        let inner = self.lock();
        ids.iter()
            .filter_map(|&id| Some((id, *inner.revocations.get(&revoked_id_hash(id))?)))
            .collect()
    }

    /// Deletes identities that have not signed in for `after_days` days, as if their owners
    /// had deleted them (SPEC.md §14). Connected identities count as active. Returns how
    /// many were deleted.
    pub fn delete_inactive(&self, today: Day, after_days: u32) -> usize {
        let after = Day::try_from(after_days).unwrap_or(Day::MAX);
        let mut inner = self.lock();
        let connected: Vec<Uuid> = inner
            .identities
            .iter()
            .filter(|(_, state)| !state.sessions.is_empty())
            .map(|(&id, _)| id)
            .collect();
        for id in connected {
            inner.touch(id, today);
        }
        let inactive: Vec<Uuid> = inner
            .identities
            .iter()
            .filter(|(_, state)| today.saturating_sub(state.active_on) >= after)
            .map(|(&id, _)| id)
            .collect();
        for &id in &inactive {
            inner.delete_identity(id);
        }
        inactive.len()
    }

    /// The owner's settings for a friend.
    pub fn permissions(&self, owner: Uuid, friend: Uuid) -> Option<Permissions> {
        self.lock().permissions.get(&(owner, friend)).copied()
    }

    /// Whether the identity shares at all (the global switch).
    pub fn sharing(&self, identity_id: Uuid) -> Option<bool> {
        self.lock().identities.get(&identity_id).map(|s| s.sharing)
    }

    /// The global switch. Stopping deletes every held position of the identity and tells
    /// the friends who could see it (SPEC.md §11).
    /// The global switch. Stopping hides positions and presence from every friend at once.
    pub fn set_sharing(&self, identity_id: Uuid, active: bool) {
        let mut inner = self.lock();
        let friends = inner.friends_of(identity_id);
        let before: Vec<bool> = friends
            .iter()
            .map(|&friend| inner.may_see(identity_id, friend))
            .collect();
        let Some(state) = inner.identities.get_mut(&identity_id) else {
            return;
        };
        if state.sharing == active {
            return;
        }
        state.sharing = active;
        inner.mark(DirtyKey::Identity(identity_id));
        if !active {
            inner.held.retain(|&(sender, _), _| sender != identity_id);
        }
        for (friend, was_visible) in friends.into_iter().zip(before) {
            if !was_visible && inner.may_see(identity_id, friend) {
                inner.reveal(identity_id, friend);
            } else if was_visible && !active {
                inner.hide(identity_id, friend);
            }
        }
    }

    // ------------------------------------------------------------ connections

    /// Registers a connected device and queues the welcome, friends' presence and held
    /// positions (SPEC.md §13: "on connect: authenticate, then synchronize").
    /// Registers a connection for the app session the client announced. Returns the
    /// connection's ID, for the other calls about it.
    pub fn connect(
        &self,
        identity_id: Uuid,
        session_id: Uuid,
        auth: Option<SessionKey>,
        outbox: Outbox,
    ) -> Option<Uuid> {
        let config = &self.config;
        let mut inner = self.lock();
        let now = Instant::now();
        let connection = Uuid::new_v4();
        // Signed out (or expired) between the upgrade and `hello`: the sweep would close the
        // connection only later (review of 2026-12-19, S3).
        if let Some(SessionKey(key)) = auth
            && !inner
                .auth
                .get(&key)
                .is_some_and(|session| session.valid(now))
        {
            return None;
        }
        let state = inner.identities.get_mut(&identity_id)?;
        // Each connection costs a task, buffers and a copy of every update: close the one
        // heard from longest ago (most likely already gone) rather than refuse the new one.
        while state.sessions.len() >= config.max_connections_per_identity.max(1) {
            let oldest = state
                .sessions
                .iter()
                .min_by_key(|(_, session)| session.last_seen)
                .map(|(&id, _)| id)?;
            state.sessions.remove(&oldest);
        }
        state.sessions.insert(
            connection,
            LiveSession {
                session_id,
                outbox: outbox.clone(),
                auth,
                last_seen: now,
                sequences: HashMap::new(),
                bucket: TokenBucket::full(config.rate_burst, now),
            },
        );
        state.last_seen = now;
        let announce = !state.online;
        state.online = true;

        let mut initial = vec![ServerMessage::Welcome {
            protocol_version: PROTOCOL_VERSION,
            identity_id,
            heartbeat_interval_ms: u32::try_from(config.heartbeat_interval.as_millis())
                .unwrap_or(u32::MAX),
            presence_ttl_ms: u32::try_from(config.presence_ttl.as_millis()).unwrap_or(u32::MAX),
        }];
        let friends: Vec<Uuid> = inner
            .friendships
            .keys()
            .filter_map(|&(a, b)| {
                (a == identity_id)
                    .then_some(b)
                    .or((b == identity_id).then_some(a))
            })
            .filter(|&friend| inner.may_see(friend, identity_id))
            .collect();
        let now_ms = now_ms();
        for friend in friends {
            initial.push(ServerMessage::Presence {
                identity_id: friend,
                online: inner.identities.get(&friend).is_some_and(|f| f.online),
            });
            if let Some(envelope) = inner.held.get(&(friend, identity_id))
                && envelope.retain_until.is_some_and(|until| until >= now_ms)
            {
                initial.push(ServerMessage::Location {
                    envelope: envelope.clone(),
                    held: true,
                });
            }
        }
        for message in initial {
            if outbox.try_send(message).is_err() {
                inner
                    .identities
                    .get_mut(&identity_id)?
                    .sessions
                    .remove(&connection);
                return None;
            }
        }
        if announce {
            for viewer in inner.viewers(identity_id) {
                inner.send(
                    viewer,
                    &ServerMessage::Presence {
                        identity_id,
                        online: true,
                    },
                );
            }
        }
        Some(connection)
    }

    /// The device closed its connection. Presence ends after the TTL, like a lost one.
    pub fn disconnect(&self, identity_id: Uuid, connection: Uuid) {
        let mut inner = self.lock();
        if let Some(state) = inner.identities.get_mut(&identity_id)
            && state.sessions.remove(&connection).is_some()
        {
            state.last_seen = Instant::now();
        }
    }

    /// Counts a received frame against the rate limit and keeps the session alive.
    /// Returns false when the frame must be dropped.
    pub fn admit(&self, identity_id: Uuid, connection: Uuid) -> bool {
        let config = &self.config;
        let mut guard = self.lock();
        let inner = &mut *guard;
        let Some(state) = inner.identities.get_mut(&identity_id) else {
            return false;
        };
        let now = Instant::now();
        let Some(session) = state.sessions.get_mut(&connection) else {
            return false;
        };
        session.last_seen = now;
        state.last_seen = now;
        let admitted = session
            .bucket
            .take(config.rate_per_second, config.rate_burst, now)
            && state
                .bucket
                .get_or_insert_with(|| TokenBucket::full(config.identity_rate_burst, now))
                .take(
                    config.identity_rate_per_second,
                    config.identity_rate_burst,
                    now,
                );
        // An open connection is use of its sign-in session: it keeps it from idling out.
        if let Some(key) = session.auth
            && let Some(auth) = inner.auth.get_mut(&key.0)
            && auth.valid(now)
        {
            auth.idle_until = now + config.session_idle_timeout;
        }
        admitted
    }

    /// Handles a message from a device. Returns rejections to send back to that device.
    pub fn handle(
        &self,
        identity_id: Uuid,
        connection: Uuid,
        message: ClientMessage,
    ) -> Vec<ServerMessage> {
        match message {
            // Only as the first message, which `ws` reads before connecting.
            ClientMessage::Hello { .. } => vec![ServerMessage::Rejected {
                code: RejectCode::InvalidMessage,
                sequence: None,
            }],
            ClientMessage::Heartbeat => Vec::new(),
            ClientMessage::StartSharing => {
                self.set_sharing(identity_id, true);
                Vec::new()
            }
            ClientMessage::StopSharing => {
                self.set_sharing(identity_id, false);
                Vec::new()
            }
            ClientMessage::Location { envelopes } => self.relay(identity_id, connection, envelopes),
        }
    }

    fn relay(
        &self,
        identity_id: Uuid,
        connection: Uuid,
        envelopes: Vec<EncryptedLocationEnvelope>,
    ) -> Vec<ServerMessage> {
        let config = &self.config;
        let reject = |code, sequence| ServerMessage::Rejected { code, sequence };
        if envelopes.len() > config.max_envelopes_per_message {
            return vec![reject(RejectCode::TooManyEnvelopes, None)];
        }
        let mut inner = self.lock();
        let Some(state) = inner.identities.get(&identity_id) else {
            return Vec::new();
        };
        if !state.sharing {
            return vec![reject(RejectCode::NotSharing, None)];
        }
        let Some(session_id) = state.sessions.get(&connection).map(|s| s.session_id) else {
            return Vec::new();
        };
        let now_ms = now_ms();
        let mut rejections = Vec::new();
        let mut recipients = HashSet::with_capacity(envelopes.len());
        for envelope in envelopes {
            let sequence = Some(envelope.sequence);
            let problem = if envelope.protocol_version != PROTOCOL_VERSION {
                Some(RejectCode::UnsupportedVersion)
            } else if envelope.sender_id != identity_id || envelope.session_id != session_id {
                Some(RejectCode::WrongSender)
            } else if envelope.ciphertext.len() > config.max_ciphertext_bytes {
                Some(RejectCode::TooLarge)
            } else if !is_envelope_ciphertext(&envelope.ciphertext) {
                Some(RejectCode::InvalidMessage)
            } else if now_ms.saturating_sub(envelope.timestamp)
                > duration_ms(config.max_message_age)
                || envelope.timestamp.saturating_sub(now_ms) > duration_ms(config.max_clock_skew)
            {
                Some(RejectCode::Stale)
            } else if envelope.retain_until.is_some_and(|until| {
                until < envelope.timestamp
                    || until - envelope.timestamp > duration_ms(config.max_retention)
            }) {
                Some(RejectCode::InvalidRetention)
            } else if !recipients.insert(envelope.recipient_id) {
                // One update has one envelope per recipient; more would only multiply the
                // work of a single message.
                Some(RejectCode::InvalidMessage)
            } else {
                None
            };
            if let Some(code) = problem {
                rejections.push(reject(code, sequence));
                continue;
            }
            let recipient = envelope.recipient_id;
            // Only friends get a place in the sequence map: for any other ID it would grow
            // with every random recipient for as long as the connection lasts (review of
            // 2026-12-20, S7). The sender knows its friends, so dropping the others here
            // tells it nothing.
            if !inner
                .friendships
                .contains_key(&pair(identity_id, recipient))
            {
                continue;
            }
            // The sequence first, for every friend: checked only for delivered envelopes,
            // an `OutOfOrder` on a repeat would tell the sender that the friend lets them
            // be seen, which is never reported (review of 2026-12-19, S2).
            let Some(session) = inner
                .identities
                .get_mut(&identity_id)
                .and_then(|s| s.sessions.get_mut(&connection))
            else {
                return rejections;
            };
            let last = session.sequences.get(&recipient).copied();
            if last.is_some_and(|last| envelope.sequence <= last) {
                rejections.push(reject(RejectCode::OutOfOrder, sequence));
                continue;
            }
            session.sequences.insert(recipient, envelope.sequence);
            // Conditions 1–3. Failures are dropped silently (see `RejectCode`).
            if !inner.may_see(identity_id, recipient) {
                continue;
            }

            // "Only while active" for this recipient: like retention off.
            let hold = envelope.retain_until.filter(|_| {
                inner
                    .permissions
                    .get(&(identity_id, recipient))
                    .is_some_and(|p| !p.share_only_while_active)
            });
            match hold {
                Some(_) => {
                    // Within a session the sequence check already ordered the updates, so an
                    // equal timestamp (same millisecond) is the newer one. The timestamp only
                    // guards against an older session of another device overtaking.
                    let newer = inner
                        .held
                        .get(&(identity_id, recipient))
                        .is_none_or(|held| held.timestamp <= envelope.timestamp);
                    if newer {
                        inner
                            .held
                            .insert((identity_id, recipient), envelope.clone());
                    }
                }
                // Retention off: nothing may stay on the server.
                None => {
                    inner.held.remove(&(identity_id, recipient));
                }
            }
            // Condition 6: only connected recipients get live updates.
            inner.send(
                recipient,
                &ServerMessage::Location {
                    envelope,
                    held: false,
                },
            );
        }
        rejections
    }

    /// Queues a message for one device; a device that cannot keep up is disconnected.
    pub fn send_to_session(&self, identity_id: Uuid, connection: Uuid, message: ServerMessage) {
        let mut inner = self.lock();
        if let Some(state) = inner.identities.get_mut(&identity_id)
            && let Some(session) = state.sessions.get(&connection)
            && session.outbox.try_send(message).is_err()
        {
            state.sessions.remove(&connection);
        }
    }

    // ------------------------------------------------------------ housekeeping

    /// Closes silent sessions, announces identities gone after the presence TTL, and
    /// deletes expired held positions, location keys and authentication sessions.
    pub fn sweep(&self) {
        let ttl = self.config.presence_ttl;
        let now = Instant::now();
        let mut inner = self.lock();
        let mut gone = Vec::new();
        for (&id, state) in &mut inner.identities {
            // Dropping a session's outbox ends its connection.
            state
                .sessions
                .retain(|_, session| now.duration_since(session.last_seen) < ttl);
            if state.online
                && state.sessions.is_empty()
                && now.duration_since(state.last_seen) >= ttl
            {
                state.online = false;
                gone.push(id);
            }
        }
        for identity_id in gone {
            for viewer in inner.viewers(identity_id) {
                inner.send(
                    viewer,
                    &ServerMessage::Presence {
                        identity_id,
                        online: false,
                    },
                );
            }
        }
        let now_ms = now_ms();
        inner
            .held
            .retain(|_, envelope| envelope.retain_until.is_some_and(|until| until >= now_ms));
        // Nobody encrypts to an expired location key.
        let mut expired = Vec::new();
        for (&id, state) in &mut inner.identities {
            state.location_keys.retain(|key| {
                let valid = key.not_after > now_ms;
                if !valid {
                    expired.push(DirtyKey::LocationKey(id, key.key_id));
                }
                valid
            });
        }
        for key in expired {
            inner.mark(key);
        }
        inner.auth.retain(|_, session| session.valid(now));
        inner.close_signed_out(now);
        inner
            .challenges
            .retain(|_, challenge| challenge.expires_at > now);
        inner.invitations.remove_expired(now);
        // A bucket idle this long has refilled; dropping it changes nothing.
        let refill = std::time::Duration::from_secs_f64(
            self.config.redeem_burst / self.config.redeem_rate_per_second,
        );
        inner
            .redeem_buckets
            .retain(|_, bucket| now.duration_since(bucket.updated) < refill);
        let refill = std::time::Duration::from_secs_f64(
            self.config.invite_burst / self.config.invite_rate_per_second,
        );
        inner
            .invite_buckets
            .retain(|_, bucket| now.duration_since(bucket.updated) < refill);
        drop(inner);
        self.limits.sweep(&self.config, now);
    }

    /// Number of held positions (for tests and diagnostics; never their content).
    pub fn held_count(&self) -> usize {
        self.lock().held.len()
    }

    /// Open WebSocket connections, including ones still saying hello.
    pub fn open_connections(&self) -> usize {
        self.connections.load(Ordering::Relaxed)
    }

    /// Ends every session's connection, for a shutdown: dropping the outboxes makes each
    /// writer send a close frame, and the clients reconnect with backoff, to the next
    /// server. Presence and held positions end with the process anyway (SPEC.md §13).
    /// Returns the number of connections closed.
    pub fn close_all_connections(&self) -> usize {
        let mut inner = self.lock();
        let mut closed = 0;
        for state in inner.identities.values_mut() {
            closed += state.sessions.len();
            state.sessions.clear();
        }
        closed
    }

    /// Totals for the periodic status line (SPEC.md §19, "Operational requirements"):
    /// counts only, nothing about any one identity.
    pub fn status(&self) -> Status {
        let inner = self.lock();
        Status {
            connections: self.open_connections(),
            identities: inner.identities.len(),
            online: inner.identities.values().filter(|s| s.online).count(),
            friendships: inner.friendships.len(),
            held_positions: inner.held.len(),
            profiles: inner.profiles.len(),
            location_keys: inner
                .identities
                .values()
                .map(|state| state.location_keys.len())
                .sum(),
            open_invitations: inner.invitations.len(),
            revoked: inner.revocations.len(),
            pending_writes: inner.persistence.as_ref().map_or(0, |p| p.dirty.len()),
        }
    }
}

/// See `Hub::status`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Status {
    pub connections: usize,
    pub identities: usize,
    /// Identities with presence.
    pub online: usize,
    pub friendships: usize,
    pub held_positions: usize,
    /// Profiles held, each sealed by one friend for another.
    pub profiles: usize,
    pub location_keys: usize,
    pub open_invitations: usize,
    /// Identities revoked since the data was last deleted.
    pub revoked: usize,
    /// Changes not yet written to the database.
    pub pending_writes: usize,
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use ed25519_dalek::{Signer as _, SigningKey};

    use super::*;
    use crate::protocol::ServerMessage as S;

    struct Device {
        id: Uuid,
        /// The app session it announced.
        session: Uuid,
        connection: Uuid,
        rx: mpsc::Receiver<ServerMessage>,
    }

    impl Device {
        fn drain(&mut self) -> Vec<ServerMessage> {
            let mut messages = Vec::new();
            while let Ok(message) = self.rx.try_recv() {
                messages.push(message);
            }
            messages
        }

        fn locations(&mut self) -> Vec<(EncryptedLocationEnvelope, bool)> {
            self.drain()
                .into_iter()
                .filter_map(|m| match m {
                    S::Location { envelope, held } => Some((envelope, held)),
                    _ => None,
                })
                .collect()
        }
    }

    fn connect(hub: &Hub, id: Uuid) -> Device {
        let (tx, rx) = mpsc::channel(hub.config().outbox_capacity);
        let session = Uuid::new_v4();
        let connection = hub.connect(id, session, None, tx).expect("connect");
        Device {
            id,
            session,
            connection,
            rx,
        }
    }

    fn envelope(from: &Device, to: Uuid, sequence: u32) -> EncryptedLocationEnvelope {
        EncryptedLocationEnvelope {
            protocol_version: PROTOCOL_VERSION,
            sender_id: from.id,
            recipient_id: to,
            session_id: from.session,
            sequence,
            timestamp: now_ms(),
            retain_until: Some(now_ms() + 60 * 60 * 1000),
            key_id: Uuid::nil(),
            ciphertext: "A".repeat(ENVELOPE_CIPHERTEXT_CHARS),
        }
    }

    fn send(hub: &Hub, from: &Device, envelopes: Vec<EncryptedLocationEnvelope>) -> Vec<S> {
        hub.handle(
            from.id,
            from.connection,
            ClientMessage::Location { envelopes },
        )
    }

    fn codes(rejections: &[S]) -> Vec<RejectCode> {
        rejections
            .iter()
            .filter_map(|m| match m {
                S::Rejected { code, .. } => Some(*code),
                _ => None,
            })
            .collect()
    }

    /// Alice and Bob are friends; Mallory knows Alice's ID but is not her friend.
    /// What a friend gets when `id` is no longer visible to them while online.
    fn hidden(id: Uuid) -> Vec<S> {
        vec![
            S::SharingStopped { identity_id: id },
            S::Presence {
                identity_id: id,
                online: false,
            },
        ]
    }

    fn setup() -> (Hub, Device, Device, Device) {
        let hub = Hub::new(Config::default());
        let (a, b, m) = (
            hub.create_identity(),
            hub.create_identity(),
            hub.create_identity(),
        );
        assert!(hub.befriend(a, b, true));
        let (mut alice, mut bob, mut mallory) =
            (connect(&hub, a), connect(&hub, b), connect(&hub, m));
        alice.drain();
        bob.drain();
        mallory.drain();
        (hub, alice, bob, mallory)
    }

    #[tokio::test]
    async fn closed_invitations_refuse_new_friendships_and_keep_old_ones() {
        let hub = Hub::new(Config {
            invitations_closed: true,
            ..Config::default()
        });
        let keys = |seed| IdentityKeys {
            signing: [seed; 32],
            encryption: [seed; 32],
        };
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        hub.register_identity(a, keys(1)).unwrap();
        hub.register_identity(b, keys(2)).unwrap();
        assert_eq!(
            hub.create_invitation(a, [7; 32]).map(|_| ()),
            Err(InvitationError::Closed)
        );
        assert_eq!(
            hub.redeem_invitation(b, InvitationSecret::Code("ABCD-EFGH"))
                .map(|_| ()),
            Err(InvitationError::Closed)
        );
        // Friends keep exchanging positions.
        assert!(hub.befriend(a, b, true));
        let (alice, mut bob) = (connect(&hub, a), connect(&hub, b));
        bob.drain();
        assert!(send(&hub, &alice, vec![envelope(&alice, b, 1)]).is_empty());
        assert_eq!(bob.locations().len(), 1);
    }

    #[tokio::test]
    async fn closing_all_connections_ends_every_session() {
        let (hub, mut alice, mut bob, mut mallory) = setup();
        assert_eq!(hub.close_all_connections(), 3);
        for device in [&mut alice, &mut bob, &mut mallory] {
            device.drain();
            // The outbox is gone: the writer sends the close frame.
            assert!(device.rx.recv().await.is_none());
        }
        // Nothing is relayed to closed sessions, and the status counts no sessions.
        assert!(send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]).is_empty());
        assert_eq!(hub.status().identities, 3);
    }

    #[tokio::test]
    async fn connect_welcomes_and_syncs_presence() {
        let hub = Hub::new(Config::default());
        let (a, b) = (hub.create_identity(), hub.create_identity());
        hub.befriend(a, b, true);
        let mut alice = connect(&hub, a);
        let welcome = alice.drain();
        assert!(matches!(welcome[0], S::Welcome { identity_id, .. } if identity_id == a));
        assert!(welcome.contains(&S::Presence {
            identity_id: b,
            online: false
        }));

        let _bob = connect(&hub, b);
        assert_eq!(
            alice.drain(),
            vec![S::Presence {
                identity_id: b,
                online: true
            }]
        );
    }

    #[tokio::test]
    async fn relays_only_between_authorized_friends() {
        let (hub, alice, mut bob, mut mallory) = setup();
        assert!(send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]).is_empty());
        assert_eq!(bob.locations().len(), 1);

        // Not a friend: dropped without telling the sender why.
        assert!(send(&hub, &alice, vec![envelope(&alice, mallory.id, 2)]).is_empty());
        assert!(send(&hub, &mallory, vec![envelope(&mallory, bob.id, 1)]).is_empty());
        assert!(mallory.drain().is_empty());
        assert!(bob.locations().is_empty());
        assert_eq!(hub.held_count(), 1);
    }

    #[tokio::test]
    async fn rejects_invalid_envelopes() {
        let (hub, alice, bob, mallory) = setup();
        let mut forged = envelope(&alice, bob.id, 1);
        forged.sender_id = mallory.id;
        let mut stale = envelope(&alice, bob.id, 2);
        stale.timestamp -= 60_000;
        let mut future = envelope(&alice, bob.id, 3);
        future.timestamp += 60_000;
        let mut retention = envelope(&alice, bob.id, 4);
        retention.retain_until = Some(retention.timestamp - 1);
        let mut version = envelope(&alice, bob.id, 5);
        version.protocol_version = 99;
        let mut not_base64 = envelope(&alice, bob.id, 6);
        not_base64.ciphertext = "{\"x\":1}".to_owned();
        let mut large = envelope(&alice, bob.id, 7);
        large.ciphertext = "A".repeat(hub.config().max_ciphertext_bytes + 1);
        // Not the length of an envelope: the relay carries nothing else.
        let mut short = envelope(&alice, bob.id, 8);
        short.ciphertext.pop();
        let mut long = envelope(&alice, bob.id, 9);
        long.ciphertext.push('A');
        let rejections = send(
            &hub,
            &alice,
            vec![
                forged, stale, future, retention, version, not_base64, large, short, long,
            ],
        );
        assert_eq!(
            codes(&rejections),
            vec![
                RejectCode::WrongSender,
                RejectCode::Stale,
                RejectCode::Stale,
                RejectCode::InvalidRetention,
                RejectCode::UnsupportedVersion,
                RejectCode::InvalidMessage,
                RejectCode::TooLarge,
                RejectCode::InvalidMessage,
                RejectCode::InvalidMessage,
            ]
        );
        assert_eq!(hub.held_count(), 0);

        let too_many = (0..=hub.config().max_envelopes_per_message)
            .map(|i| envelope(&alice, bob.id, u32::try_from(i).unwrap()))
            .collect();
        assert_eq!(
            codes(&send(&hub, &alice, too_many)),
            vec![RejectCode::TooManyEnvelopes]
        );
    }

    #[test]
    fn dev_payload_prefix_matches_the_simulator_format() {
        // The simulator's `encodeDevPayload` starts every payload with this JSON.
        assert_eq!(
            URL_SAFE_NO_PAD.encode(br#"{"format":"dev-"#),
            DEV_PAYLOAD_PREFIX
        );
    }

    #[tokio::test]
    async fn development_payloads_only_with_dev_auth() {
        let (hub, alice, mut bob, _) = setup();
        let mut plaintext = envelope(&alice, bob.id, 1);
        plaintext.ciphertext = URL_SAFE_NO_PAD.encode(
            br#"{"format":"dev-unencrypted-v1","levelId":"l0","point":[1,2],"accuracyMeters":3}"#,
        );
        // The same, padded to the length of an envelope.
        let mut padded = envelope(&alice, bob.id, 2);
        let json = format!(
            r#"{{"format":"dev-unencrypted-v1","pad":"{}"}}"#,
            "x".repeat(161 - 40)
        );
        padded.ciphertext = URL_SAFE_NO_PAD.encode(json);
        assert_eq!(padded.ciphertext.len(), ENVELOPE_CIPHERTEXT_CHARS);
        // One message each: an update has one envelope per recipient.
        let mut rejections = send(&hub, &alice, vec![plaintext]);
        rejections.extend(send(&hub, &alice, vec![padded]));
        if cfg!(feature = "dev-auth") {
            assert!(rejections.is_empty());
            assert_eq!(bob.locations().len(), 2);
        } else {
            assert_eq!(
                codes(&rejections),
                vec![RejectCode::InvalidMessage, RejectCode::InvalidMessage]
            );
            assert!(bob.locations().is_empty());
        }
    }

    #[tokio::test]
    async fn rejects_replayed_and_reordered_sequences() {
        let (hub, alice, mut bob, _) = setup();
        let first = envelope(&alice, bob.id, 5);
        assert!(send(&hub, &alice, vec![first.clone()]).is_empty());
        assert_eq!(
            codes(&send(&hub, &alice, vec![first])),
            vec![RejectCode::OutOfOrder]
        );
        assert_eq!(
            codes(&send(&hub, &alice, vec![envelope(&alice, bob.id, 4)])),
            vec![RejectCode::OutOfOrder]
        );
        assert_eq!(bob.locations().len(), 1);
    }

    /// Review of 2026-12-19, S2: a repeated sequence gets the same answer whether or not the
    /// envelope was delivered, so it does not tell whether a friend lets them be seen (the
    /// delivered case is `rejects_replayed_and_reordered_sequences`).
    #[tokio::test]
    async fn sequence_answers_do_not_reveal_permissions() {
        let (hub, alice, mut bob, _) = setup();
        let mut hidden = Permissions::DEFAULT;
        hidden.allow_viewing_their_location = false;
        assert!(hub.set_permissions(bob.id, alice.id, hidden));
        let first = envelope(&alice, bob.id, 1);
        assert!(send(&hub, &alice, vec![first.clone()]).is_empty());
        assert_eq!(
            codes(&send(&hub, &alice, vec![first])),
            vec![RejectCode::OutOfOrder]
        );
        assert!(bob.locations().is_empty());
    }

    /// Review of 2026-12-20, S7: envelopes to IDs that are not friends are dropped before the
    /// sequence check, so random recipients cannot make the connection's sequence map grow.
    #[tokio::test]
    async fn envelopes_to_strangers_leave_no_sequence_state() {
        let (hub, alice, mut bob, mut mallory) = setup();
        let strangers = (0..hub.config().max_envelopes_per_message)
            .map(|_| envelope(&alice, Uuid::new_v4(), 1))
            .collect();
        assert!(send(&hub, &alice, strangers).is_empty());
        let first = envelope(&alice, mallory.id, 1);
        assert!(send(&hub, &alice, vec![first.clone()]).is_empty());
        assert!(send(&hub, &alice, vec![first]).is_empty());
        {
            let inner = hub.lock();
            let session = &inner.identities[&alice.id].sessions[&alice.connection];
            assert!(session.sequences.is_empty());
        }
        assert!(mallory.locations().is_empty());
        // A friend still gets the sequence check.
        let to_bob = envelope(&alice, bob.id, 1);
        assert!(send(&hub, &alice, vec![to_bob.clone()]).is_empty());
        assert_eq!(
            codes(&send(&hub, &alice, vec![to_bob])),
            vec![RejectCode::OutOfOrder]
        );
        assert_eq!(bob.locations().len(), 1);
    }

    /// S6: a timestamp far in the past or future is stale, not an overflow.
    #[tokio::test]
    async fn extreme_timestamps_are_stale() {
        let (hub, alice, bob, _) = setup();
        for (sequence, timestamp) in [(1, i64::MIN), (2, i64::MAX)] {
            let mut extreme = envelope(&alice, bob.id, sequence);
            extreme.timestamp = timestamp;
            extreme.retain_until = None;
            assert_eq!(
                codes(&send(&hub, &alice, vec![extreme])),
                vec![RejectCode::Stale]
            );
        }
    }

    /// S3: signed out between the upgrade and `hello`: no connection.
    #[tokio::test]
    async fn connect_refuses_an_ended_sign_in_session() {
        let hub = Hub::new(Config::default());
        let id = hub.create_identity();
        let token = hub.issue_session(id).expect("session");
        let (_, auth) = hub.authenticate_session(&token).expect("valid");
        hub.revoke_session(&token);
        let (tx, _rx) = mpsc::channel(4);
        assert!(hub.connect(id, Uuid::new_v4(), Some(auth), tx).is_none());
    }

    /// S1: sockets that have not said `hello` count against the identity, not only the slots.
    #[tokio::test]
    async fn handshakes_are_capped_per_identity() {
        let hub = Arc::new(Hub::new(Config {
            max_connections_per_identity: 2,
            ..Config::default()
        }));
        let (a, b) = (hub.create_identity(), hub.create_identity());
        let one = hub.handshake(a).expect("first");
        let _two = hub.handshake(a).expect("second");
        assert!(hub.handshake(a).is_none());
        assert!(
            hub.handshake(b).is_some(),
            "another identity is not affected"
        );
        drop(one);
        assert!(hub.handshake(a).is_some());
    }

    /// S6: a friend who redeems an invitation does not destroy it for whom it was meant.
    #[tokio::test]
    async fn a_friend_redeeming_leaves_the_invitation() {
        let hub = Hub::new(Config::default());
        let keys = |seed| IdentityKeys {
            signing: [seed; 32],
            encryption: [seed; 32],
        };
        let (a, b, c) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        for (id, seed) in [(a, 1), (b, 2), (c, 3)] {
            hub.register_identity(id, keys(seed)).unwrap();
        }
        assert!(hub.befriend(a, b, true));
        let token = [9; 32];
        hub.create_invitation(a, Sha256::digest(token).into())
            .expect("created");
        assert_eq!(
            hub.redeem_invitation(b, InvitationSecret::Token(token))
                .map(|_| ()),
            Err(InvitationError::AlreadyFriends)
        );
        assert!(
            hub.redeem_invitation(c, InvitationSecret::Token(token))
                .is_ok()
        );
    }

    #[tokio::test]
    async fn holds_last_position_for_reconnecting_friend() {
        let (hub, alice, bob, _) = setup();
        let bob_id = bob.id;
        hub.disconnect(bob.id, bob.connection);
        drop(bob);
        send(&hub, &alice, vec![envelope(&alice, bob_id, 1)]);
        let latest = envelope(&alice, bob_id, 2);
        send(&hub, &alice, vec![latest.clone()]);

        let mut bob = connect(&hub, bob_id);
        assert_eq!(bob.locations(), vec![(latest, true)]);

        // Retention switched off: the held position is deleted at once.
        let mut off = envelope(&alice, bob_id, 3);
        off.retain_until = None;
        send(&hub, &alice, vec![off]);
        assert_eq!(hub.held_count(), 0);
    }

    #[tokio::test]
    async fn expired_held_positions_are_not_delivered() {
        let (hub, alice, bob, _) = setup();
        let mut short = envelope(&alice, bob.id, 1);
        short.retain_until = Some(short.timestamp);
        send(&hub, &alice, vec![short]);
        std::thread::sleep(Duration::from_millis(5));
        hub.sweep();
        assert_eq!(hub.held_count(), 0);
    }

    #[tokio::test]
    async fn stop_sharing_deletes_held_and_blocks_updates() {
        let (hub, alice, mut bob, _) = setup();
        send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]);
        bob.drain();
        hub.handle(alice.id, alice.connection, ClientMessage::StopSharing);
        assert_eq!(hub.held_count(), 0);
        assert_eq!(bob.drain(), hidden(alice.id));
        assert_eq!(
            codes(&send(&hub, &alice, vec![envelope(&alice, bob.id, 2)])),
            vec![RejectCode::NotSharing]
        );
        hub.handle(alice.id, alice.connection, ClientMessage::StartSharing);
        assert!(send(&hub, &alice, vec![envelope(&alice, bob.id, 3)]).is_empty());
        assert_eq!(bob.locations().len(), 1);
    }

    #[tokio::test]
    async fn revoking_permission_takes_effect_immediately() {
        let (hub, alice, mut bob, _) = setup();
        send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]);
        bob.drain();
        // Bob no longer wants to see Alice.
        hub.set_permissions(
            bob.id,
            alice.id,
            Permissions {
                share_my_location: true,
                allow_viewing_their_location: false,
                ..Permissions::DEFAULT
            },
        );
        assert_eq!(hub.held_count(), 0);
        send(&hub, &alice, vec![envelope(&alice, bob.id, 2)]);
        assert!(bob.locations().is_empty());

        // Alice stops sharing with Bob only.
        hub.set_permissions(bob.id, alice.id, Permissions::DEFAULT);
        send(&hub, &alice, vec![envelope(&alice, bob.id, 3)]);
        bob.drain();
        hub.set_permissions(
            alice.id,
            bob.id,
            Permissions {
                share_my_location: false,
                allow_viewing_their_location: true,
                ..Permissions::DEFAULT
            },
        );
        assert_eq!(bob.drain(), hidden(alice.id));
        assert_eq!(hub.held_count(), 0);
    }

    #[tokio::test]
    async fn only_while_active_holds_no_last_known_position() {
        let (hub, alice, mut bob, _) = setup();
        send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]);
        assert_eq!(hub.held_count(), 1);
        let only_while_active = Permissions {
            share_only_while_active: true,
            ..Permissions::DEFAULT
        };
        // Switching it on deletes what is held, and later updates are not held.
        hub.set_permissions(alice.id, bob.id, only_while_active);
        assert_eq!(hub.held_count(), 0);
        bob.drain();
        send(&hub, &alice, vec![envelope(&alice, bob.id, 2)]);
        assert_eq!(bob.locations().len(), 1, "live delivery continues");
        assert_eq!(hub.held_count(), 0);
        assert_eq!(hub.permissions(alice.id, bob.id), Some(only_while_active));
    }

    #[test]
    fn a_deleted_id_can_be_registered_again_only_with_its_own_key() {
        let hub = Hub::new(Config::default());
        let id = Uuid::new_v4();
        let keys = |seed| IdentityKeys {
            signing: [seed; 32],
            encryption: [seed; 32],
        };
        hub.register_identity(id, keys(1)).unwrap();
        assert!(hub.delete_identity(id));
        assert!(matches!(
            hub.register_identity(id, keys(2)),
            Err(RegisterError::Exists)
        ));
        // The same signing key with another encryption key is another identity.
        let mixed = IdentityKeys {
            signing: [1; 32],
            encryption: [2; 32],
        };
        assert_eq!(hub.register_identity(id, mixed), Err(RegisterError::Exists));
        hub.register_identity(id, keys(1)).unwrap();
    }

    #[test]
    fn a_tombstone_from_before_both_keys_were_hashed_still_counts() {
        let id = Uuid::new_v4();
        let keys = |seed| IdentityKeys {
            signing: [seed; 32],
            encryption: [seed; 32],
        };
        let old = Tombstone {
            id_hash: tombstone_id_hash(id),
            key_hash: Tombstone::signing_key_hash(id, &keys(1)),
        };
        assert_ne!(old.key_hash, Tombstone::new(id, &keys(1)).key_hash);
        let snapshot = Snapshot {
            tombstones: vec![old],
            ..Snapshot::default()
        };
        let (hub, _) = Hub::with_snapshot(Config::default(), snapshot);
        assert_eq!(
            hub.register_identity(id, keys(2)),
            Err(RegisterError::Exists)
        );
        hub.register_identity(id, keys(1)).unwrap();
    }

    /// A registered identity with the signature that revokes it.
    fn revocable(hub: &Hub, seed: u8) -> (Uuid, IdentityKeys, [u8; 64]) {
        let key = SigningKey::from_bytes(&[seed; 32]);
        let id = Uuid::new_v4();
        let keys = IdentityKeys {
            signing: key.verifying_key().to_bytes(),
            encryption: [seed; 32],
        };
        hub.register_identity(id, keys).unwrap();
        let signature = key.sign(&crate::auth::revoke_message(id, &keys)).to_bytes();
        (id, keys, signature)
    }

    #[tokio::test]
    async fn a_revoked_identity_is_gone_for_good() {
        let (hub, _) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let (alice, keys, signature) = revocable(&hub, 1);
        let (bob, _, _) = revocable(&hub, 2);
        assert!(hub.befriend(alice, bob, true));
        let token = hub.issue_session(alice).unwrap();
        let mut bobs = connect(&hub, bob);
        bobs.drain();
        hub.take_dirty();
        let other = IdentityKeys {
            encryption: [9; 32],
            ..keys
        };

        // Other keys than the identity's: refused, and nothing happens.
        assert_eq!(
            hub.revoke_identity(alice, &other, signature),
            Err(RevokeError::Unknown)
        );
        assert!(hub.identity_keys(alice).is_some());
        assert!(hub.revocations(&[alice]).is_empty());
        assert_eq!(hub.status().revoked, 0);

        assert_eq!(hub.revoke_identity(alice, &keys, signature), Ok(()));
        // Gone as if deleted: the identity, its sessions and its friendships.
        assert_eq!(hub.identity_keys(alice), None);
        assert_eq!(hub.authenticate(&token), None);
        assert!(hub.friends(bob).is_empty());
        assert!(!bobs.drain().is_empty(), "the friend is told");
        // The signature is kept and handed out for this ID only.
        assert_eq!(
            hub.revocations(&[bob, alice, Uuid::new_v4()]),
            vec![(alice, signature)]
        );
        assert_eq!(hub.status().revoked, 1);
        let id_hash = revoked_id_hash(alice);
        let written: Vec<Record> = hub
            .take_dirty()
            .into_iter()
            .filter_map(|(_, r)| r)
            .collect();
        assert!(written.contains(&Record::Revocation(Revocation { id_hash, signature })));
        assert!(
            written
                .iter()
                .any(|r| matches!(r, Record::NoIdentity(id, _) if *id == alice))
        );

        // The ID never comes back, with any key.
        assert_eq!(
            hub.register_identity(alice, keys),
            Err(RegisterError::Revoked)
        );
        assert_eq!(
            hub.register_identity(alice, other),
            Err(RegisterError::Revoked)
        );
        assert!(!hub.ensure_identity(alice));

        // Revoking again: fine with the same keys, refused with others. What is kept stays.
        assert_eq!(hub.revoke_identity(alice, &keys, [7; 64]), Ok(()));
        assert_eq!(
            hub.revoke_identity(alice, &other, signature),
            Err(RevokeError::Unknown)
        );
        assert_eq!(hub.revocations(&[alice]), vec![(alice, signature)]);
        assert!(hub.take_dirty().is_empty());
    }

    /// Review of 2026-12-20, S9: a revoked ID that is live all the same (registered again by
    /// a relay without revocations) is deleted on load, and by revoking it again.
    #[tokio::test]
    async fn a_revoked_id_that_came_back_is_deleted() {
        let (hub, _) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let (alice, keys, signature) = revocable(&hub, 1);
        let (bob, _, _) = revocable(&hub, 2);
        assert!(hub.befriend(alice, bob, true));
        let records = |hub: &Hub| -> Vec<Record> {
            hub.take_dirty()
                .into_iter()
                .filter_map(|(_, r)| r)
                .collect()
        };
        let mut snapshot = Snapshot::default();
        for record in records(&hub) {
            match record {
                Record::Identity(identity) => snapshot.identities.push(identity),
                Record::Friendship(friendship) => snapshot.friendships.push(friendship),
                _ => {}
            }
        }
        assert_eq!(snapshot.identities.len(), 2);
        assert_eq!(snapshot.friendships.len(), 1);
        snapshot.revocations.push(Revocation {
            id_hash: revoked_id_hash(alice),
            signature,
        });

        let (loaded, _) = Hub::with_snapshot(Config::default(), snapshot);
        assert_eq!(loaded.identity_keys(alice), None);
        assert!(loaded.identity_keys(bob).is_some());
        assert!(loaded.friends(bob).is_empty());
        assert_eq!(
            loaded.register_identity(alice, keys),
            Err(RegisterError::Revoked)
        );
        // The database follows: the identity's row goes, with its friendships.
        assert!(
            records(&loaded)
                .iter()
                .any(|r| matches!(r, Record::NoIdentity(id, _) if *id == alice))
        );

        // Live in memory all the same: revoking again deletes it.
        let (hub, _) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let (carol, keys, signature) = revocable(&hub, 3);
        hub.lock()
            .revocations
            .insert(revoked_id_hash(carol), signature);
        assert!(hub.identity_keys(carol).is_some());
        let mut other = signature;
        other[0] ^= 1;
        assert_eq!(
            hub.revoke_identity(carol, &keys, other),
            Ok(()),
            "the kept signature decides, not the one sent"
        );
        assert_eq!(hub.identity_keys(carol), None);
    }

    #[test]
    fn revoking_needs_an_identity_that_was_here_with_these_keys() {
        let hub = Hub::new(Config::default());
        // Never registered: nothing is kept, and the ID stays free.
        let stranger = Uuid::new_v4();
        let keys = IdentityKeys {
            signing: [3; 32],
            encryption: [3; 32],
        };
        assert_eq!(
            hub.revoke_identity(stranger, &keys, [0; 64]),
            Err(RevokeError::Unknown)
        );
        assert!(hub.revocations(&[stranger]).is_empty());
        hub.register_identity(stranger, keys).unwrap();

        // An identity without keys (development only).
        let keyless = Uuid::new_v4();
        assert!(hub.ensure_identity(keyless));
        assert_eq!(
            hub.revoke_identity(keyless, &keys, [0; 64]),
            Err(RevokeError::Unknown)
        );

        // Deleted before, for example by whoever took the phone: still revoked, but only
        // with the keys it had.
        let (alice, keys, signature) = revocable(&hub, 4);
        assert!(hub.delete_identity(alice));
        for other in [
            IdentityKeys {
                signing: [5; 32],
                ..keys
            },
            IdentityKeys {
                encryption: [5; 32],
                ..keys
            },
        ] {
            assert_eq!(
                hub.revoke_identity(alice, &other, signature),
                Err(RevokeError::Unknown)
            );
        }
        assert_eq!(hub.revoke_identity(alice, &keys, signature), Ok(()));
        assert_eq!(hub.revocations(&[alice]), vec![(alice, signature)]);
        assert_eq!(
            hub.register_identity(alice, keys),
            Err(RegisterError::Revoked)
        );
    }

    #[test]
    fn revocations_are_loaded_at_startup() {
        let id = Uuid::new_v4();
        let snapshot = Snapshot {
            revocations: vec![Revocation {
                id_hash: revoked_id_hash(id),
                signature: [8; 64],
            }],
            ..Snapshot::default()
        };
        let (hub, _) = Hub::with_snapshot(Config::default(), snapshot);
        assert_eq!(hub.revocations(&[id]), vec![(id, [8; 64])]);
        let keys = IdentityKeys {
            signing: [1; 32],
            encryption: [1; 32],
        };
        assert_eq!(hub.register_identity(id, keys), Err(RegisterError::Revoked));
    }

    #[tokio::test]
    async fn global_stop_and_resume() {
        let (hub, alice, mut bob, _) = setup();
        send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]);
        bob.drain();
        hub.set_sharing(alice.id, false);
        assert_eq!(hub.sharing(alice.id), Some(false));
        assert_eq!(hub.held_count(), 0);
        assert_eq!(bob.drain(), hidden(alice.id));
        assert_eq!(
            codes(&send(&hub, &alice, vec![envelope(&alice, bob.id, 2)])),
            vec![RejectCode::NotSharing]
        );
        // While stopped, Alice's presence is hidden too, also from a new connection.
        let mut bob_again = connect(&hub, bob.id);
        assert!(!bob_again.drain().iter().any(|m| matches!(
            m,
            S::Presence { identity_id, .. } if *identity_id == alice.id
        )));
        hub.set_sharing(alice.id, true);
        assert_eq!(
            bob.drain(),
            vec![S::Presence {
                identity_id: alice.id,
                online: true
            }]
        );
        send(&hub, &alice, vec![envelope(&alice, bob.id, 3)]);
        assert_eq!(bob.locations().len(), 1);
    }

    #[tokio::test]
    async fn unfriending_stops_delivery_and_deletes_held_positions() {
        let (hub, mut alice, mut bob, _) = setup();
        send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]);
        bob.drain();
        assert_eq!(hub.held_count(), 1);
        assert!(hub.unfriend(bob.id, alice.id));
        assert_eq!(hub.held_count(), 0);
        assert_eq!(bob.drain(), hidden(alice.id));
        assert_eq!(alice.drain(), hidden(bob.id));
        send(&hub, &alice, vec![envelope(&alice, bob.id, 2)]);
        assert!(bob.locations().is_empty());
        assert!(!hub.unfriend(bob.id, alice.id));
    }

    /// Review of 2026-12-20, S8: both sides hear that a friendship ended, also one that could
    /// not see the other, so that its app loads the friend list and asks about a revocation.
    #[tokio::test]
    async fn an_ended_friendship_reaches_a_side_that_saw_nothing() {
        let (hub, mut alice, mut bob, _) = setup();
        hub.handle(alice.id, alice.connection, ClientMessage::StopSharing);
        assert_eq!(bob.drain(), hidden(alice.id));
        alice.drain();
        assert!(hub.unfriend(alice.id, bob.id));
        assert_eq!(
            bob.drain(),
            vec![S::SharingStopped {
                identity_id: alice.id
            }]
        );
        assert_eq!(alice.drain(), hidden(bob.id));
    }

    #[tokio::test]
    async fn deleting_an_identity_ends_everything_it_had() {
        let (hub, alice, mut bob, _) = setup();
        let token = hub.issue_session(alice.id).unwrap();
        send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]);
        send(&hub, &bob, vec![envelope(&bob, alice.id, 1)]);
        bob.drain();
        assert_eq!(hub.held_count(), 2);

        assert!(hub.delete_identity(alice.id));
        assert_eq!(hub.held_count(), 0);
        assert_eq!(bob.drain(), hidden(alice.id));
        assert!(hub.friends(bob.id).is_empty());
        assert_eq!(hub.authenticate(&token), None);
        assert_eq!(hub.identity_keys(alice.id), None);
        // Its connection's outbox is gone, which closes the socket.
        let mut alice = alice;
        alice.drain();
        assert!(alice.rx.recv().await.is_none());
        assert!(!hub.delete_identity(alice.id));
    }

    #[tokio::test]
    async fn identities_unused_for_too_long_are_deleted() {
        let hub = Hub::new(Config::default());
        let (a, b, c) = (
            hub.create_identity(),
            hub.create_identity(),
            hub.create_identity(),
        );
        assert!(hub.befriend(a, b, true));
        let mut bob = connect(&hub, b);
        bob.drain();
        let day = today();
        assert_eq!(hub.delete_inactive(day + 59, 60), 0);
        // Bob is connected, so he counts as active: Alice and Carol go.
        assert_eq!(hub.delete_inactive(day + 60, 60), 2);
        assert!(hub.friends(b).is_empty());
        assert!(!hub.delete_identity(a));
        assert!(!hub.delete_identity(c));
        assert!(hub.delete_identity(b));
    }

    #[test]
    fn signing_in_records_the_day_once() {
        let keys = IdentityKeys {
            signing: [1; 32],
            encryption: [2; 32],
        };
        let id = Uuid::new_v4();
        let long_ago = today() - 100;
        let snapshot = Snapshot {
            identities: vec![IdentityRecord {
                id,
                keys,
                sharing: true,
                active_on: long_ago,
            }],
            friendships: Vec::new(),
            tombstones: Vec::new(),
            location_keys: Vec::new(),
            revocations: Vec::new(),
        };
        let (hub, _) = Hub::with_snapshot(Config::default(), snapshot);
        let token = hub.issue_session(id).unwrap();
        let records = hub.take_dirty();
        assert!(matches!(
            records[..],
            [(_, Some(Record::Identity(IdentityRecord { active_on, .. })))] if active_on == today()
        ));
        // Same day again: nothing new to store.
        assert_eq!(hub.authenticate(&token), Some(id));
        assert_eq!(hub.dirty_count(), 0);
        assert_eq!(hub.delete_inactive(today() + 59, 60), 0);
    }

    #[tokio::test]
    async fn unverified_friends_exchange_nothing_until_both_verify() {
        let hub = Hub::new(Config::default());
        let (a, b) = (hub.create_identity(), hub.create_identity());
        let (mut alice, mut bob) = (connect(&hub, a), connect(&hub, b));
        alice.drain();
        bob.drain();
        assert!(hub.befriend(a, b, false));
        send(&hub, &alice, vec![envelope(&alice, b, 1)]);
        assert!(bob.drain().is_empty());

        assert!(hub.verify_friend(a, b));
        assert!(bob.drain().is_empty(), "one side is not enough");
        assert!(hub.verify_friend(b, a));
        // Now verified: each sees the other online, and positions flow.
        assert_eq!(
            bob.drain(),
            vec![S::Presence {
                identity_id: a,
                online: true
            }]
        );
        assert_eq!(
            alice.drain(),
            vec![S::Presence {
                identity_id: b,
                online: true
            }]
        );
        send(&hub, &alice, vec![envelope(&alice, b, 2)]);
        assert_eq!(bob.locations().len(), 1);
    }

    #[test]
    fn short_codes_are_forgiving_to_type() {
        let code = new_code();
        assert_eq!(code.len(), 8);
        assert!(code.bytes().all(|c| CODE_ALPHABET.contains(&c)));
        assert_eq!(normalize_code(" ab0l-oi9z "), "AB01019Z");
    }

    #[tokio::test(start_paused = true)]
    async fn presence_ends_after_ttl() {
        let (hub, alice, mut bob, _) = setup();
        let ttl = hub.config().presence_ttl;
        hub.disconnect(alice.id, alice.connection);
        tokio::time::advance(ttl - Duration::from_secs(1)).await;
        hub.sweep();
        assert!(bob.drain().is_empty());

        // Bob's own session stays alive through heartbeats.
        assert!(hub.admit(bob.id, bob.connection));
        tokio::time::advance(Duration::from_secs(2)).await;
        hub.sweep();
        assert_eq!(
            bob.drain(),
            vec![S::Presence {
                identity_id: alice.id,
                online: false
            }]
        );

        // A silent session is closed after the TTL.
        tokio::time::advance(ttl).await;
        hub.sweep();
        assert!(bob.rx.recv().await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn rate_limits_per_session() {
        let (hub, alice, _, _) = setup();
        let burst = hub.config().rate_burst as usize;
        let admitted = (0..burst + 5)
            .filter(|_| hub.admit(alice.id, alice.connection))
            .count();
        assert_eq!(admitted, burst);
        tokio::time::advance(Duration::from_secs(1)).await;
        assert!(hub.admit(alice.id, alice.connection));
    }

    #[tokio::test(start_paused = true)]
    async fn rate_limits_per_identity_over_all_connections() {
        let hub = Hub::new(Config {
            rate_burst: 10.0,
            identity_rate_burst: 15.0,
            ..Config::default()
        });
        let id = hub.create_identity();
        let (one, two) = (connect(&hub, id), connect(&hub, id));
        let admitted = (0..10).filter(|_| hub.admit(id, one.connection)).count()
            + (0..10).filter(|_| hub.admit(id, two.connection)).count();
        assert_eq!(admitted, 15);
    }

    #[tokio::test(start_paused = true)]
    async fn a_new_connection_closes_the_oldest_beyond_the_limit() {
        let hub = Hub::new(Config {
            max_connections_per_identity: 2,
            ..Config::default()
        });
        let id = hub.create_identity();
        let mut first = connect(&hub, id);
        tokio::time::advance(Duration::from_secs(1)).await;
        let mut second = connect(&hub, id);
        tokio::time::advance(Duration::from_secs(1)).await;
        // The first was heard from last: the second is the oldest now.
        assert!(hub.admit(id, first.connection));
        let mut third = connect(&hub, id);
        first.drain();
        second.drain();
        third.drain();
        assert!(first.rx.try_recv().is_err());
        assert!(second.rx.recv().await.is_none());
        assert!(hub.admit(id, first.connection));
        assert!(!hub.admit(id, second.connection));
        assert!(hub.admit(id, third.connection));
    }

    #[test]
    fn refuses_connections_beyond_the_total() {
        let hub = Arc::new(Hub::new(Config {
            max_connections: 2,
            ..Config::default()
        }));
        let one = hub.connection_slot().expect("first");
        let _two = hub.connection_slot().expect("second");
        assert!(hub.connection_slot().is_none());
        drop(one);
        assert!(hub.connection_slot().is_some());
    }

    #[tokio::test]
    async fn one_envelope_per_recipient_and_message() {
        let (hub, alice, mut bob, _) = setup();
        let rejections = send(
            &hub,
            &alice,
            vec![envelope(&alice, bob.id, 1), envelope(&alice, bob.id, 2)],
        );
        assert_eq!(
            rejections,
            vec![S::Rejected {
                code: RejectCode::InvalidMessage,
                sequence: Some(2),
            }]
        );
        assert_eq!(bob.locations().len(), 1);
    }

    #[tokio::test]
    async fn slow_clients_are_disconnected() {
        let hub = Hub::new(Config {
            outbox_capacity: 8,
            ..Config::default()
        });
        let (a, b) = (hub.create_identity(), hub.create_identity());
        hub.befriend(a, b, true);
        let alice = connect(&hub, a);
        let mut bob = connect(&hub, b);
        for sequence in 1..=20 {
            send(&hub, &alice, vec![envelope(&alice, b, sequence)]);
        }
        let received = bob.locations().len();
        assert!(received < 20, "received {received}");
        assert!(bob.rx.recv().await.is_none());
    }

    #[tokio::test]
    async fn befriending_again_keeps_permissions() {
        let (hub, alice, mut bob, _) = setup();
        hub.set_permissions(
            alice.id,
            bob.id,
            Permissions {
                share_my_location: false,
                allow_viewing_their_location: true,
                ..Permissions::DEFAULT
            },
        );
        bob.drain();
        assert!(hub.befriend(alice.id, bob.id, true));
        assert!(bob.drain().is_empty());
        send(&hub, &alice, vec![envelope(&alice, bob.id, 1)]);
        assert!(bob.locations().is_empty());
        assert!(!hub.ensure_identity(alice.id));
    }

    #[test]
    fn changes_become_records_that_restore_the_same_state() {
        let keys = |seed| IdentityKeys {
            signing: [seed; 32],
            encryption: [seed; 32],
        };
        let (hub, _notify) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let (a, b, dev) = (Uuid::new_v4(), Uuid::new_v4(), hub.create_identity());
        hub.register_identity(a, keys(1)).unwrap();
        hub.register_identity(b, keys(2)).unwrap();
        hub.befriend(a, b, true);
        hub.befriend(a, dev, true);
        let approximate = Permissions {
            location_precision: crate::protocol::LocationPrecision::Approximate,
            ..Permissions::DEFAULT
        };
        hub.set_permissions(b, a, approximate);
        hub.set_sharing(a, false);

        let records: Vec<Record> = hub
            .take_dirty()
            .into_iter()
            .filter_map(|(_, r)| r)
            .collect();
        assert_eq!(hub.dirty_count(), 0);
        // Identities first; nothing for the identity without keys or its friendship.
        assert!(matches!(records[0], Record::Identity(_)));
        assert_eq!(records.len(), 3);
        let snapshot = Snapshot {
            identities: records
                .iter()
                .filter_map(|r| match r {
                    Record::Identity(i) => Some(*i),
                    _ => None,
                })
                .collect(),
            friendships: records
                .iter()
                .filter_map(|r| match r {
                    Record::Friendship(f) => Some(*f),
                    _ => None,
                })
                .collect(),
            tombstones: Vec::new(),
            location_keys: Vec::new(),
            revocations: Vec::new(),
        };
        let (restored, _) = Hub::with_snapshot(Config::default(), snapshot);
        assert_eq!(
            restored.friends(a),
            hub.friends(a)
                .into_iter()
                .filter(|f| f.id == b)
                .collect::<Vec<_>>()
        );
        assert_eq!(restored.permissions(b, a), Some(approximate));
        assert_eq!(restored.sharing(a), Some(false));

        hub.unfriend(a, b);
        let (p, q) = pair(a, b);
        assert_eq!(
            hub.take_dirty(),
            vec![(DirtyKey::Friendship(p, q), Some(Record::NoFriendship(p, q)))]
        );
        // Without a database nothing is collected.
        let plain = Hub::new(Config::default());
        plain.create_identity();
        assert!(plain.take_dirty().is_empty());
    }

    #[test]
    fn sessions_expire_and_can_be_revoked() {
        let hub = Hub::new(Config::default());
        let id = hub.create_identity();
        let token = hub.issue_session(id).unwrap();
        assert_eq!(hub.authenticate(&token), Some(id));
        assert_eq!(hub.authenticate("guess"), None);
        hub.revoke_session(&token);
        assert_eq!(hub.authenticate(&token), None);
        assert!(hub.issue_session(Uuid::new_v4()).is_none());
    }

    // ------------------------------------------------------------ location keys

    const HOUR_MS: i64 = 60 * 60 * 1000;

    /// A registered identity with its signing key.
    struct Owner {
        id: Uuid,
        key: SigningKey,
    }

    fn owner(hub: &Hub, seed: u8) -> Owner {
        let key = SigningKey::from_bytes(&[seed; 32]);
        let id = Uuid::new_v4();
        let keys = IdentityKeys {
            signing: key.verifying_key().to_bytes(),
            encryption: [seed; 32],
        };
        hub.register_identity(id, keys).unwrap();
        Owner { id, key }
    }

    /// A certificate signed by `owner`, for the identity `id`.
    fn certificate_for(
        owner: &Owner,
        id: Uuid,
        not_after: i64,
        public_key: [u8; 32],
    ) -> LocationKey {
        let mut key = LocationKey {
            key_id: Uuid::new_v4(),
            not_after,
            public_key,
            signature: [0; 64],
        };
        key.signature = owner
            .key
            .sign(&crate::location_keys::certificate_bytes(id, &key))
            .to_bytes();
        key
    }

    fn certificate(owner: &Owner, not_after: i64) -> LocationKey {
        certificate_for(owner, owner.id, not_after, rand::random())
    }

    fn location_keys_of(hub: &Hub, viewer: Uuid, friend: Uuid) -> Vec<LocationKey> {
        hub.friends(viewer)
            .into_iter()
            .find(|record| record.id == friend)
            .expect("a friend")
            .location_keys
    }

    fn certificates(messages: Vec<S>) -> Vec<(Uuid, Uuid)> {
        messages
            .into_iter()
            .filter_map(|m| match m {
                S::LocationKey {
                    identity_id,
                    certificate,
                } => Some((identity_id, certificate.key_id)),
                _ => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn location_keys_reach_verified_friends_only() {
        let hub = Hub::new(Config::default());
        let (alice, bob, carol, mallory) = (
            owner(&hub, 1),
            owner(&hub, 2),
            owner(&hub, 3),
            owner(&hub, 4),
        );
        assert!(hub.befriend(alice.id, bob.id, true));
        // Carol is a friend by link: nobody compared keys yet.
        assert!(hub.befriend(alice.id, carol.id, false));
        let (mut b, mut c, mut m) = (
            connect(&hub, bob.id),
            connect(&hub, carol.id),
            connect(&hub, mallory.id),
        );
        for device in [&mut b, &mut c, &mut m] {
            device.drain();
        }

        let key = certificate(&alice, now_ms() + 13 * HOUR_MS);
        assert_eq!(hub.add_location_key(alice.id, key), Ok(()));
        assert_eq!(certificates(b.drain()), vec![(alice.id, key.key_id)]);
        assert!(c.drain().is_empty());
        assert!(m.drain().is_empty());
        assert_eq!(location_keys_of(&hub, bob.id, alice.id), vec![key]);
        assert!(location_keys_of(&hub, carol.id, alice.id).is_empty());

        // Verified by one side only is not enough, in either direction.
        assert!(hub.verify_friend(carol.id, alice.id));
        assert!(location_keys_of(&hub, carol.id, alice.id).is_empty());
        assert!(location_keys_of(&hub, alice.id, carol.id).is_empty());
        assert!(hub.verify_friend(alice.id, carol.id));
        assert_eq!(location_keys_of(&hub, carol.id, alice.id), vec![key]);
        assert_eq!(hub.status().location_keys, 1);
    }

    #[tokio::test]
    async fn a_location_key_must_be_signed_usable_and_short_lived() {
        let hub = Hub::new(Config::default());
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        let soon = now_ms() + 13 * HOUR_MS;
        let add = |key| hub.add_location_key(alice.id, key);

        // Signed by someone else, or by Alice for another identity or with other content.
        let by_bob = certificate_for(&bob, alice.id, soon, [7; 32]);
        assert_eq!(add(by_bob), Err(LocationKeyError::Invalid));
        let for_bob = certificate_for(&alice, bob.id, soon, [7; 32]);
        assert_eq!(add(for_bob), Err(LocationKeyError::Invalid));
        let mut extended = certificate(&alice, soon);
        extended.not_after += 1;
        assert_eq!(add(extended), Err(LocationKeyError::Invalid));
        let mut other_key = certificate(&alice, soon);
        other_key.public_key[0] ^= 1;
        assert_eq!(add(other_key), Err(LocationKeyError::Invalid));
        assert_eq!(hub.status().location_keys, 0);

        // The limit counts refused uploads too: start again.
        let hub = Hub::new(Config::default());
        let alice = owner(&hub, 1);
        let add = |key| hub.add_location_key(alice.id, key);
        // A key of low order, signed correctly (order 8, with and without the top bit).
        let mut low: [u8; 32] = [
            0xe0, 0xeb, 0x7a, 0x7c, 0x3b, 0x41, 0xb8, 0xae, 0x16, 0x56, 0xe3, 0xfa, 0xf1, 0x9f,
            0xc4, 0x6a, 0xda, 0x09, 0x8d, 0xeb, 0x9c, 0x32, 0xb1, 0xfd, 0x86, 0x62, 0x05, 0x16,
            0x5f, 0x49, 0xb8, 0x00,
        ];
        let low_order = certificate_for(&alice, alice.id, soon, low);
        assert_eq!(add(low_order), Err(LocationKeyError::Invalid));
        low[31] |= 0x80;
        let low_order = certificate_for(&alice, alice.id, soon, low);
        assert_eq!(add(low_order), Err(LocationKeyError::Invalid));
        assert_eq!(hub.status().location_keys, 0);

        // Expired, or valid for longer than a certificate may be.
        let hub = Hub::new(Config::default());
        let alice = owner(&hub, 1);
        let add = |key| hub.add_location_key(alice.id, key);
        let max = duration_ms(hub.config().location_key_max_ahead);
        assert_eq!(max, 13 * HOUR_MS + 5 * 60 * 1000);
        let expired = certificate(&alice, now_ms());
        assert_eq!(add(expired), Err(LocationKeyError::Lifetime));
        let too_long = certificate(&alice, now_ms() + max + 1000);
        assert_eq!(add(too_long), Err(LocationKeyError::Lifetime));
        let longest = certificate(&alice, now_ms() + max - 1000);
        assert_eq!(add(longest), Ok(()));
        assert_eq!(hub.status().location_keys, 1);

        // Identities that do not exist, or have no keys.
        let key = certificate(&alice, soon);
        assert_eq!(
            hub.add_location_key(Uuid::new_v4(), key),
            Err(LocationKeyError::Unknown)
        );
        let development = hub.create_identity();
        assert_eq!(
            hub.add_location_key(development, key),
            Err(LocationKeyError::Unknown)
        );
    }

    #[tokio::test]
    async fn uploading_a_stored_location_key_again_changes_nothing() {
        let (hub, notify) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let _ = notify;
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        assert!(hub.befriend(alice.id, bob.id, true));
        let mut b = connect(&hub, bob.id);
        let soon = now_ms() + 13 * HOUR_MS;
        let key = certificate(&alice, soon);
        assert_eq!(hub.add_location_key(alice.id, key), Ok(()));
        b.drain();
        hub.take_dirty();

        // After every sign-in, as often as it likes: no message, no write, no limit.
        for _ in 0..20 {
            assert_eq!(hub.add_location_key(alice.id, key), Ok(()));
        }
        assert!(b.drain().is_empty());
        assert_eq!(hub.dirty_count(), 0);

        // The key ID stays with its certificate.
        let mut reused = certificate(&alice, soon);
        reused.key_id = key.key_id;
        assert_eq!(
            hub.add_location_key(alice.id, reused),
            Err(LocationKeyError::Conflict)
        );
        assert_eq!(location_keys_of(&hub, bob.id, alice.id), vec![key]);

        // New ones are limited per identity.
        let burst = hub.config().location_key_burst;
        assert!((burst - 4.0).abs() < f64::EPSILON);
        for _ in 1..4 {
            assert_eq!(
                hub.add_location_key(alice.id, certificate(&alice, soon)),
                Ok(())
            );
        }
        assert_eq!(
            hub.add_location_key(alice.id, certificate(&alice, soon)),
            Err(LocationKeyError::RateLimited)
        );
        // Bob's limit is his own.
        assert_eq!(
            hub.add_location_key(bob.id, certificate(&bob, soon)),
            Ok(())
        );
    }

    #[tokio::test]
    async fn a_new_location_key_replaces_the_one_that_ends_first() {
        let config = Config {
            max_location_keys: 2,
            ..Config::default()
        };
        let (hub, _notify) = Hub::with_snapshot(config, Snapshot::default());
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        assert!(hub.befriend(alice.id, bob.id, true));
        let now = now_ms();
        let first = certificate(&alice, now + 2 * HOUR_MS);
        let second = certificate(&alice, now + HOUR_MS);
        let third = certificate(&alice, now + 3 * HOUR_MS);
        for key in [first, second] {
            assert_eq!(hub.add_location_key(alice.id, key), Ok(()));
        }
        hub.take_dirty();
        assert_eq!(hub.add_location_key(alice.id, third), Ok(()));
        let mut kept = location_keys_of(&hub, bob.id, alice.id);
        kept.sort_by_key(|key| key.not_after);
        assert_eq!(kept, vec![first, third]);
        // The database follows: one deleted, one added.
        let mut records: Vec<Record> = hub
            .take_dirty()
            .into_iter()
            .filter_map(|(_, r)| r)
            .collect();
        records.sort_by_key(|record| matches!(record, Record::LocationKey(..)));
        assert_eq!(
            records,
            vec![
                Record::NoLocationKey(alice.id, second.key_id),
                Record::LocationKey(alice.id, third)
            ]
        );
    }

    #[tokio::test]
    async fn expired_location_keys_are_deleted() {
        let (hub, _notify) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        assert!(hub.befriend(alice.id, bob.id, true));
        let short = certificate(&alice, now_ms() + 40);
        let long = certificate(&alice, now_ms() + HOUR_MS);
        for key in [short, long] {
            assert_eq!(hub.add_location_key(alice.id, key), Ok(()));
        }
        hub.take_dirty();
        std::thread::sleep(Duration::from_millis(60));
        // Not handed out from the moment it expired, even before the sweep.
        assert_eq!(location_keys_of(&hub, bob.id, alice.id), vec![long]);
        assert_eq!(hub.status().location_keys, 2);
        hub.sweep();
        assert_eq!(hub.status().location_keys, 1);
        assert_eq!(
            hub.take_dirty(),
            vec![(
                DirtyKey::LocationKey(alice.id, short.key_id),
                Some(Record::NoLocationKey(alice.id, short.key_id))
            )]
        );
    }

    #[tokio::test]
    async fn location_keys_are_stored_after_their_identity_and_go_with_it() {
        // In whatever order the changes are kept: the key's row refers to the identity's.
        for seed in 0..16 {
            let (hub, _notify) = Hub::with_snapshot(Config::default(), Snapshot::default());
            let owner = owner(&hub, seed);
            for _ in 0..3 {
                let key = certificate(&owner, now_ms() + HOUR_MS);
                assert_eq!(hub.add_location_key(owner.id, key), Ok(()));
            }
            let first = hub.take_dirty().into_iter().next();
            assert!(matches!(first, Some((_, Some(Record::Identity(_))))));
        }
        let (hub, _notify) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let alice = owner(&hub, 1);
        let key = certificate(&alice, now_ms() + HOUR_MS);
        assert_eq!(hub.add_location_key(alice.id, key), Ok(()));
        let records: Vec<Record> = hub
            .take_dirty()
            .into_iter()
            .filter_map(|(_, r)| r)
            .collect();
        assert!(matches!(
            records[..],
            [Record::Identity(_), Record::LocationKey(id, stored)] if id == alice.id && stored == key
        ));

        assert!(hub.delete_identity(alice.id));
        assert_eq!(hub.status().location_keys, 0);
        // A write that was still pending for the key deletes instead of storing.
        hub.mark_dirty([DirtyKey::LocationKey(alice.id, key.key_id)]);
        let records: Vec<Record> = hub
            .take_dirty()
            .into_iter()
            .filter_map(|(_, r)| r)
            .collect();
        assert!(matches!(
            records[..],
            [Record::NoIdentity(..), Record::NoLocationKey(id, key_id)]
                if id == alice.id && key_id == key.key_id
        ));
    }

    #[tokio::test]
    async fn location_keys_survive_a_restart() {
        let key = |seed: u8, not_after| LocationKey {
            key_id: Uuid::new_v4(),
            not_after,
            public_key: [seed; 32],
            signature: [seed; 64],
        };
        let (a, b, gone) = (Uuid::new_v4(), Uuid::new_v4(), Uuid::new_v4());
        let record = |id, seed| IdentityRecord {
            id,
            keys: IdentityKeys {
                signing: [seed; 32],
                encryption: [seed; 32],
            },
            sharing: true,
            active_on: today(),
        };
        let (stored, expired, orphan) = (
            key(1, now_ms() + HOUR_MS),
            key(2, now_ms() - 1),
            key(3, now_ms() + HOUR_MS),
        );
        let (first, second) = pair(a, b);
        let snapshot = Snapshot {
            identities: vec![record(a, 1), record(b, 2)],
            friendships: vec![FriendshipRecord {
                a: first,
                b: second,
                a_verified_b: true,
                b_verified_a: true,
                a_permissions: Permissions::DEFAULT,
                b_permissions: Permissions::DEFAULT,
            }],
            tombstones: Vec::new(),
            location_keys: vec![(a, stored), (a, expired), (gone, orphan)],
            revocations: Vec::new(),
        };
        let (hub, _notify) = Hub::with_snapshot(Config::default(), snapshot);
        assert_eq!(location_keys_of(&hub, b, a), vec![stored]);
        // The expired one is deleted from the database by the first sweep.
        hub.sweep();
        assert_eq!(
            hub.take_dirty(),
            vec![(
                DirtyKey::LocationKey(a, expired.key_id),
                Some(Record::NoLocationKey(a, expired.key_id))
            )]
        );
    }
    fn profile(version: u64) -> EncryptedProfile {
        EncryptedProfile {
            profile_version: version,
            key_id: Uuid::new_v4(),
            ciphertext: "A".repeat(PROFILE_CIPHERTEXT_CHARS),
        }
    }

    /// The profile that `viewer` gets from `friend`, and the version of its own that the
    /// server holds for that friend.
    fn profile_of(
        hub: &Hub,
        viewer: Uuid,
        friend: Uuid,
    ) -> (Option<EncryptedProfile>, Option<u64>) {
        hub.friends(viewer)
            .into_iter()
            .find(|record| record.id == friend)
            .map(|record| (record.profile, record.my_profile_version))
            .expect("a friend")
    }

    fn profiles(messages: Vec<S>) -> Vec<(Uuid, u64)> {
        messages
            .into_iter()
            .filter_map(|message| match message {
                S::Profile {
                    identity_id,
                    profile,
                } => Some((identity_id, profile.profile_version)),
                _ => None,
            })
            .collect()
    }

    #[tokio::test]
    async fn profiles_reach_verified_friends_only() {
        let hub = Hub::new(Config::default());
        let (alice, bob, carol, mallory) = (
            owner(&hub, 1),
            owner(&hub, 2),
            owner(&hub, 3),
            owner(&hub, 4),
        );
        assert!(hub.befriend(alice.id, bob.id, true));
        // Carol is a friend by link: nobody compared keys yet.
        assert!(hub.befriend(alice.id, carol.id, false));
        let (mut b, mut c, mut m) = (
            connect(&hub, bob.id),
            connect(&hub, carol.id),
            connect(&hub, mallory.id),
        );
        for device in [&mut b, &mut c, &mut m] {
            device.drain();
        }

        let (for_bob, for_carol, for_mallory) = (profile(1), profile(1), profile(1));
        let sent = vec![
            (bob.id, for_bob.clone()),
            (carol.id, for_carol),
            (mallory.id, for_mallory),
            (Uuid::new_v4(), profile(1)),
        ];
        // Kept for the verified friend alone; the answer is the same either way.
        assert_eq!(hub.set_profiles(alice.id, sent), Ok(1));
        assert_eq!(profiles(b.drain()), vec![(alice.id, 1)]);
        assert!(c.drain().is_empty());
        assert!(m.drain().is_empty());
        assert_eq!(hub.status().profiles, 1);
        assert_eq!(profile_of(&hub, bob.id, alice.id), (Some(for_bob), None));
        assert_eq!(profile_of(&hub, alice.id, bob.id), (None, Some(1)));
        assert_eq!(profile_of(&hub, carol.id, alice.id), (None, None));
        assert_eq!(profile_of(&hub, alice.id, carol.id), (None, None));

        // One side verifying is not enough; both are.
        assert!(hub.verify_friend(alice.id, carol.id));
        assert_eq!(
            hub.set_profiles(alice.id, vec![(carol.id, profile(1))]),
            Ok(0)
        );
        assert!(hub.verify_friend(carol.id, alice.id));
        assert_eq!(
            hub.set_profiles(alice.id, vec![(carol.id, profile(1))]),
            Ok(1)
        );
        assert_eq!(profiles(c.drain()), vec![(alice.id, 1)]);
    }

    #[tokio::test]
    async fn the_latest_profile_is_kept_and_an_older_one_never_replaces_it() {
        let hub = Hub::new(Config::default());
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        assert!(hub.befriend(alice.id, bob.id, true));
        let mut b = connect(&hub, bob.id);
        b.drain();
        let set = |profile: &EncryptedProfile| {
            hub.set_profiles(alice.id, vec![(bob.id, profile.clone())])
        };

        let (second, third) = (profile(2), profile(3));
        assert_eq!(set(&second), Ok(1));
        assert_eq!(set(&third), Ok(1));
        assert_eq!(profiles(b.drain()), vec![(alice.id, 2), (alice.id, 3)]);
        // An older one is dropped: no message, and the newer one stays.
        assert_eq!(set(&second), Ok(0));
        assert!(b.drain().is_empty());
        assert_eq!(profile_of(&hub, bob.id, alice.id).0, Some(third.clone()));
        // The same one again is kept and not announced again.
        assert_eq!(set(&third), Ok(1));
        assert!(b.drain().is_empty());
        // The same version sealed again (to a newer location key) replaces it.
        let again = profile(3);
        assert_eq!(set(&again), Ok(1));
        assert_eq!(profiles(b.drain()), vec![(alice.id, 3)]);
        assert_eq!(profile_of(&hub, bob.id, alice.id).0, Some(again));
        assert_eq!(hub.status().profiles, 1);
    }

    #[tokio::test]
    async fn a_profile_must_have_the_form_of_one() {
        let hub = Hub::new(Config::default());
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        assert!(hub.befriend(alice.id, bob.id, true));
        let with = |change: fn(&mut EncryptedProfile)| {
            let mut changed = profile(1);
            change(&mut changed);
            // A good one first: nothing of a request is kept when one part is refused.
            hub.set_profiles(alice.id, vec![(bob.id, profile(1)), (bob.id, changed)])
        };
        assert_eq!(with(|p| p.ciphertext.push('A')), Err(ProfileError::Invalid));
        assert_eq!(
            with(|p| {
                p.ciphertext.pop();
            }),
            Err(ProfileError::Invalid)
        );
        assert_eq!(
            with(|p| p.ciphertext.replace_range(0..1, "+")),
            Err(ProfileError::Invalid)
        );
        assert_eq!(
            with(|p| p.ciphertext.replace_range(0..1, "=")),
            Err(ProfileError::Invalid)
        );
        assert_eq!(
            with(|p| p.profile_version = MAX_PROFILE_VERSION + 1),
            Err(ProfileError::Invalid)
        );
        assert_eq!(hub.status().profiles, 0);
        assert_eq!(with(|p| p.profile_version = MAX_PROFILE_VERSION), Ok(2));

        assert_eq!(
            hub.set_profiles(Uuid::new_v4(), vec![(bob.id, profile(1))]),
            Err(ProfileError::Unknown)
        );
    }

    #[tokio::test]
    async fn profile_uploads_are_limited() {
        let config = Config::default();
        let (burst, most) = (config.profile_burst, config.max_profiles_per_request);
        assert_eq!((burst, most), (6.0, 64));
        let hub = Hub::new(config);
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        assert!(hub.befriend(alice.id, bob.id, true));

        // Too many in one request, or malformed: refused before the limit counts it.
        let many = |count: usize| (0..count).map(|_| (bob.id, profile(1))).collect::<Vec<_>>();
        assert_eq!(
            hub.set_profiles(alice.id, many(most + 1)),
            Err(ProfileError::TooMany)
        );
        assert_eq!(hub.set_profiles(alice.id, many(most)), Ok(most));
        for _ in 1..6 {
            assert_eq!(hub.set_profiles(alice.id, many(1)), Ok(1));
        }
        assert_eq!(
            hub.set_profiles(alice.id, many(1)),
            Err(ProfileError::RateLimited)
        );
        // The limit is per identity.
        assert_eq!(
            hub.set_profiles(bob.id, vec![(alice.id, profile(1))]),
            Ok(1)
        );
    }

    #[tokio::test]
    async fn profiles_go_with_the_friendship_and_with_either_identity() {
        let hub = Hub::new(Config::default());
        let (alice, bob, carol) = (owner(&hub, 1), owner(&hub, 2), owner(&hub, 3));
        assert!(hub.befriend(alice.id, bob.id, true));
        assert!(hub.befriend(alice.id, carol.id, true));
        assert!(hub.befriend(bob.id, carol.id, true));
        let both = |from: Uuid, x: Uuid, y: Uuid| {
            hub.set_profiles(from, vec![(x, profile(1)), (y, profile(1))])
        };
        assert_eq!(both(alice.id, bob.id, carol.id), Ok(2));
        assert_eq!(both(bob.id, alice.id, carol.id), Ok(2));
        assert_eq!(both(carol.id, alice.id, bob.id), Ok(2));
        assert_eq!(hub.status().profiles, 6);

        // Unfriending: both directions of that pair.
        assert!(hub.unfriend(alice.id, bob.id));
        assert_eq!(hub.status().profiles, 4);
        // Friends again: nothing of before comes back.
        assert!(hub.befriend(alice.id, bob.id, true));
        assert_eq!(profile_of(&hub, bob.id, alice.id), (None, None));
        assert_eq!(profile_of(&hub, alice.id, bob.id), (None, None));

        // Deleting an identity: what it sent and what was sent to it.
        assert!(hub.delete_identity(carol.id));
        assert_eq!(hub.status().profiles, 0);
    }

    #[tokio::test]
    async fn profiles_are_never_written_to_the_database() {
        let (hub, notify) = Hub::with_snapshot(Config::default(), Snapshot::default());
        let _ = notify;
        let (alice, bob) = (owner(&hub, 1), owner(&hub, 2));
        assert!(hub.befriend(alice.id, bob.id, true));
        hub.take_dirty();
        assert_eq!(
            hub.set_profiles(alice.id, vec![(bob.id, profile(1))]),
            Ok(1)
        );
        assert_eq!(hub.dirty_count(), 0);
    }
}
