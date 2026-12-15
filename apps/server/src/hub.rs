//! In-memory relay state: sessions, presence, friendships, permissions and held positions.
//!
//! Location data stays here only as ciphertext, in memory, and is never logged
//! (SPEC.md §12–15). A restart loses presence and held positions by design (§13).
//! Identities, friendships and permissions move to PostgreSQL later (§14).

use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest, Sha256};
use tokio::sync::mpsc;
use tokio::time::Instant;
use uuid::Uuid;

use crate::config::Config;
use crate::protocol::{
    ClientMessage, EncryptedLocationEnvelope, PROTOCOL_VERSION, RejectCode, ServerMessage,
};

pub type Outbox = mpsc::Sender<ServerMessage>;

/// One direction of a friendship, as set by its owner (SPEC.md §11).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Permissions {
    /// The owner shares their location with the friend.
    pub share: bool,
    /// The owner allows viewing the friend's location.
    pub view: bool,
}

impl Permissions {
    pub const ALL: Self = Self {
        share: true,
        view: true,
    };
}

const MAX_SIGNATURE_BYTES: usize = 512;

struct AuthSession {
    identity_id: Uuid,
    expires_at: Instant,
    /// Refreshed on use; the session ends early when this passes.
    idle_until: Instant,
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
}

/// Sessions are stored by the hash of their token, so a memory dump does not reveal
/// usable tokens.
fn token_hash(token: &str) -> [u8; 32] {
    Sha256::digest(token.as_bytes()).into()
}

struct TokenBucket {
    tokens: f64,
    updated: Instant,
}

struct LiveSession {
    outbox: Outbox,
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
}

#[derive(Default)]
struct Inner {
    identities: HashMap<Uuid, IdentityState>,
    auth: HashMap<[u8; 32], AuthSession>,
    challenges: HashMap<Uuid, Challenge>,
    auth_bucket: Option<TokenBucket>,
    /// Unordered pair (smaller ID first) → key-verified.
    friendships: HashMap<(Uuid, Uuid), bool>,
    /// (owner, friend) → the owner's settings for that friend.
    permissions: HashMap<(Uuid, Uuid), Permissions>,
    /// (sender, recipient) → the held last known position.
    held: HashMap<(Uuid, Uuid), EncryptedLocationEnvelope>,
}

pub struct Hub {
    config: Config,
    inner: Mutex<Inner>,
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

fn is_base64url(value: &str) -> bool {
    value
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

impl Inner {
    /// Authorization conditions 1–3 of SPEC.md §11 (4–6 are checked by the caller).
    fn may_see(&self, sender: Uuid, recipient: Uuid) -> bool {
        self.friendships
            .get(&pair(sender, recipient))
            .copied()
            .unwrap_or(false)
            && self
                .permissions
                .get(&(sender, recipient))
                .is_some_and(|p| p.share)
            && self
                .permissions
                .get(&(recipient, sender))
                .is_some_and(|p| p.view)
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
    pub fn new(config: Config) -> Self {
        Self {
            config,
            inner: Mutex::new(Inner::default()),
        }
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
    // Until the authentication protocol and invitations exist (they need the reviewed crypto
    // design), these are only reachable from tests and the `dev-auth` routes.

    pub fn create_identity(&self) -> Uuid {
        let id = Uuid::new_v4();
        self.ensure_identity(id);
        id
    }

    /// Creates the identity unless it exists. Returns false if it existed already.
    ///
    /// Identities will live in PostgreSQL and survive restarts; until then development
    /// clients recreate theirs with this after a server restart.
    pub fn ensure_identity(&self, id: Uuid) -> bool {
        self.insert_identity(id, None)
    }

    fn insert_identity(&self, id: Uuid, keys: Option<IdentityKeys>) -> bool {
        let mut inner = self.lock();
        if inner.identities.contains_key(&id) {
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
            },
        );
        true
    }

    /// Registers an identity with its public keys (after the caller checked the proof of
    /// possession, see `auth`).
    pub fn register_identity(&self, id: Uuid, keys: IdentityKeys) -> Result<(), RegisterError> {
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

    /// Takes one token from the global bucket for challenges, registrations and sign-ins.
    pub fn admit_auth_request(&self) -> bool {
        let config = &self.config;
        let mut inner = self.lock();
        let now = Instant::now();
        let bucket = inner.auth_bucket.get_or_insert(TokenBucket {
            tokens: config.auth_burst,
            updated: now,
        });
        let elapsed = now.duration_since(bucket.updated).as_secs_f64();
        bucket.updated = now;
        bucket.tokens =
            (bucket.tokens + elapsed * config.auth_rate_per_second).min(config.auth_burst);
        if bucket.tokens < 1.0 {
            return false;
        }
        bucket.tokens -= 1.0;
        true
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
        let mut inner = self.lock();
        let session = inner.auth.get_mut(&token_hash(token))?;
        let now = Instant::now();
        if session.expires_at <= now || session.idle_until <= now {
            return None;
        }
        session.idle_until = now + self.config.session_idle_timeout;
        Some(session.identity_id)
    }

    pub fn revoke_session(&self, token: &str) {
        self.lock().auth.remove(&token_hash(token));
    }

    /// Creates a friendship with full permissions in both directions. Idempotent.
    pub fn befriend(&self, a: Uuid, b: Uuid, verified: bool) -> bool {
        let mut inner = self.lock();
        if a == b || !inner.identities.contains_key(&a) || !inner.identities.contains_key(&b) {
            return false;
        }
        if inner.friendships.contains_key(&pair(a, b)) {
            // Already friends: keep the permissions each side chose.
            return true;
        }
        inner.friendships.insert(pair(a, b), verified);
        inner.permissions.insert((a, b), Permissions::ALL);
        inner.permissions.insert((b, a), Permissions::ALL);
        for (identity, friend) in [(a, b), (b, a)] {
            if inner.identities[&identity].online && inner.may_see(identity, friend) {
                inner.send(
                    friend,
                    &ServerMessage::Presence {
                        identity_id: identity,
                        online: true,
                    },
                );
            }
        }
        true
    }

    /// Changes one direction of a friendship. Revoking takes effect at once (SPEC.md §11):
    /// delivery stops and held positions for the relationship are deleted.
    pub fn set_permissions(&self, owner: Uuid, friend: Uuid, permissions: Permissions) -> bool {
        let mut inner = self.lock();
        if !inner.friendships.contains_key(&pair(owner, friend)) {
            return false;
        }
        let owner_was_visible = inner.may_see(owner, friend);
        let friend_was_visible = inner.may_see(friend, owner);
        inner.permissions.insert((owner, friend), permissions);
        if owner_was_visible && !inner.may_see(owner, friend) {
            inner.held.remove(&(owner, friend));
            inner.send(
                friend,
                &ServerMessage::SharingStopped { identity_id: owner },
            );
        }
        if friend_was_visible && !inner.may_see(friend, owner) {
            inner.held.remove(&(friend, owner));
        }
        true
    }

    // ------------------------------------------------------------ connections

    /// Registers a connected device and queues the welcome, friends' presence and held
    /// positions (SPEC.md §13: "on connect: authenticate, then synchronize").
    pub fn connect(&self, identity_id: Uuid, outbox: Outbox) -> Option<Uuid> {
        let config = &self.config;
        let mut inner = self.lock();
        let now = Instant::now();
        let session_id = Uuid::new_v4();
        let state = inner.identities.get_mut(&identity_id)?;
        state.sessions.insert(
            session_id,
            LiveSession {
                outbox: outbox.clone(),
                last_seen: now,
                sequences: HashMap::new(),
                bucket: TokenBucket {
                    tokens: config.rate_burst,
                    updated: now,
                },
            },
        );
        state.last_seen = now;
        let announce = !state.online;
        state.online = true;

        let mut initial = vec![ServerMessage::Welcome {
            protocol_version: PROTOCOL_VERSION,
            identity_id,
            session_id,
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
                    .remove(&session_id);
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
        Some(session_id)
    }

    /// The device closed its connection. Presence ends after the TTL, like a lost one.
    pub fn disconnect(&self, identity_id: Uuid, session_id: Uuid) {
        let mut inner = self.lock();
        if let Some(state) = inner.identities.get_mut(&identity_id)
            && state.sessions.remove(&session_id).is_some()
        {
            state.last_seen = Instant::now();
        }
    }

    /// Counts a received frame against the rate limit and keeps the session alive.
    /// Returns false when the frame must be dropped.
    pub fn admit(&self, identity_id: Uuid, session_id: Uuid) -> bool {
        let config = &self.config;
        let mut inner = self.lock();
        let Some(state) = inner.identities.get_mut(&identity_id) else {
            return false;
        };
        let now = Instant::now();
        let Some(session) = state.sessions.get_mut(&session_id) else {
            return false;
        };
        session.last_seen = now;
        state.last_seen = now;
        let bucket = &mut session.bucket;
        let elapsed = now.duration_since(bucket.updated).as_secs_f64();
        bucket.tokens = (bucket.tokens + elapsed * config.rate_per_second).min(config.rate_burst);
        bucket.updated = now;
        if bucket.tokens < 1.0 {
            return false;
        }
        bucket.tokens -= 1.0;
        true
    }

    /// Handles a message from a device. Returns rejections to send back to that device.
    pub fn handle(
        &self,
        identity_id: Uuid,
        session_id: Uuid,
        message: ClientMessage,
    ) -> Vec<ServerMessage> {
        match message {
            ClientMessage::Heartbeat => Vec::new(),
            ClientMessage::StartSharing => {
                if let Some(state) = self.lock().identities.get_mut(&identity_id) {
                    state.sharing = true;
                }
                Vec::new()
            }
            ClientMessage::StopSharing => {
                self.stop_sharing(identity_id);
                Vec::new()
            }
            ClientMessage::Location { envelopes } => self.relay(identity_id, session_id, envelopes),
        }
    }

    fn stop_sharing(&self, identity_id: Uuid) {
        let mut inner = self.lock();
        let Some(state) = inner.identities.get_mut(&identity_id) else {
            return;
        };
        state.sharing = false;
        inner.held.retain(|&(sender, _), _| sender != identity_id);
        for viewer in inner.viewers(identity_id) {
            inner.send(viewer, &ServerMessage::SharingStopped { identity_id });
        }
    }

    fn relay(
        &self,
        identity_id: Uuid,
        session_id: Uuid,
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
        let now_ms = now_ms();
        let mut rejections = Vec::new();
        for envelope in envelopes {
            let sequence = Some(envelope.sequence);
            let problem = if envelope.protocol_version != PROTOCOL_VERSION {
                Some(RejectCode::UnsupportedVersion)
            } else if envelope.sender_id != identity_id || envelope.session_id != session_id {
                Some(RejectCode::WrongSender)
            } else if envelope.ciphertext.len() > config.max_ciphertext_bytes
                || envelope.signature.len() > MAX_SIGNATURE_BYTES
            {
                Some(RejectCode::TooLarge)
            } else if !is_base64url(&envelope.ciphertext) || !is_base64url(&envelope.signature) {
                Some(RejectCode::InvalidMessage)
            } else if now_ms - envelope.timestamp > duration_ms(config.max_message_age)
                || envelope.timestamp - now_ms > duration_ms(config.max_clock_skew)
            {
                Some(RejectCode::Stale)
            } else if envelope.retain_until.is_some_and(|until| {
                until < envelope.timestamp
                    || until - envelope.timestamp > duration_ms(config.max_retention)
            }) {
                Some(RejectCode::InvalidRetention)
            } else {
                None
            };
            if let Some(code) = problem {
                rejections.push(reject(code, sequence));
                continue;
            }
            let recipient = envelope.recipient_id;
            // Conditions 1–3. Failures are dropped silently (see `RejectCode`).
            if !inner.may_see(identity_id, recipient) {
                continue;
            }
            let Some(session) = inner
                .identities
                .get_mut(&identity_id)
                .and_then(|s| s.sessions.get_mut(&session_id))
            else {
                return rejections;
            };
            let last = session.sequences.get(&recipient).copied();
            if last.is_some_and(|last| envelope.sequence <= last) {
                rejections.push(reject(RejectCode::OutOfOrder, sequence));
                continue;
            }
            session.sequences.insert(recipient, envelope.sequence);

            match envelope.retain_until {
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
    pub fn send_to_session(&self, identity_id: Uuid, session_id: Uuid, message: ServerMessage) {
        let mut inner = self.lock();
        if let Some(state) = inner.identities.get_mut(&identity_id)
            && let Some(session) = state.sessions.get(&session_id)
            && session.outbox.try_send(message).is_err()
        {
            state.sessions.remove(&session_id);
        }
    }

    // ------------------------------------------------------------ housekeeping

    /// Closes silent sessions, announces identities gone after the presence TTL, and
    /// deletes expired held positions and authentication sessions.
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
        inner
            .auth
            .retain(|_, session| session.expires_at > now && session.idle_until > now);
        inner
            .challenges
            .retain(|_, challenge| challenge.expires_at > now);
    }

    /// Number of held positions (for tests and diagnostics; never their content).
    pub fn held_count(&self) -> usize {
        self.lock().held.len()
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;
    use crate::protocol::ServerMessage as S;

    struct Device {
        id: Uuid,
        session: Uuid,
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
        let session = hub.connect(id, tx).expect("connect");
        Device { id, session, rx }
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
            ciphertext: "c2VjcmV0".to_owned(),
            signature: "c2ln".to_owned(),
        }
    }

    fn send(hub: &Hub, from: &Device, envelopes: Vec<EncryptedLocationEnvelope>) -> Vec<S> {
        hub.handle(from.id, from.session, ClientMessage::Location { envelopes })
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
        let rejections = send(
            &hub,
            &alice,
            vec![forged, stale, future, retention, version, not_base64, large],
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

    #[tokio::test]
    async fn holds_last_position_for_reconnecting_friend() {
        let (hub, alice, bob, _) = setup();
        let bob_id = bob.id;
        hub.disconnect(bob.id, bob.session);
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
        hub.handle(alice.id, alice.session, ClientMessage::StopSharing);
        assert_eq!(hub.held_count(), 0);
        assert_eq!(
            bob.drain(),
            vec![S::SharingStopped {
                identity_id: alice.id
            }]
        );
        assert_eq!(
            codes(&send(&hub, &alice, vec![envelope(&alice, bob.id, 2)])),
            vec![RejectCode::NotSharing]
        );
        hub.handle(alice.id, alice.session, ClientMessage::StartSharing);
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
                share: true,
                view: false,
            },
        );
        assert_eq!(hub.held_count(), 0);
        send(&hub, &alice, vec![envelope(&alice, bob.id, 2)]);
        assert!(bob.locations().is_empty());

        // Alice stops sharing with Bob only.
        hub.set_permissions(bob.id, alice.id, Permissions::ALL);
        send(&hub, &alice, vec![envelope(&alice, bob.id, 3)]);
        bob.drain();
        hub.set_permissions(
            alice.id,
            bob.id,
            Permissions {
                share: false,
                view: true,
            },
        );
        assert_eq!(
            bob.drain(),
            vec![S::SharingStopped {
                identity_id: alice.id
            }]
        );
        assert_eq!(hub.held_count(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn presence_ends_after_ttl() {
        let (hub, alice, mut bob, _) = setup();
        let ttl = hub.config().presence_ttl;
        hub.disconnect(alice.id, alice.session);
        tokio::time::advance(ttl - Duration::from_secs(1)).await;
        hub.sweep();
        assert!(bob.drain().is_empty());

        // Bob's own session stays alive through heartbeats.
        assert!(hub.admit(bob.id, bob.session));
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
            .filter(|_| hub.admit(alice.id, alice.session))
            .count();
        assert_eq!(admitted, burst);
        tokio::time::advance(Duration::from_secs(1)).await;
        assert!(hub.admit(alice.id, alice.session));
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
                share: false,
                view: true,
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
}
