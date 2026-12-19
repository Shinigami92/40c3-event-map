use std::time::Duration;

use crate::limits::Action;

/// Server settings. Defaults follow SPEC.md §13 ("suggested initial parameters").
#[derive(Debug, Clone)]
pub struct Config {
    /// Origins allowed to open a WebSocket (protection against cross-site WebSocket use).
    pub allowed_origins: Vec<String>,
    pub heartbeat_interval: Duration,
    /// A session without any message for this long is closed; an identity without sessions
    /// for this long is announced offline.
    pub presence_ttl: Duration,
    /// Location messages older than this on arrival are rejected.
    pub max_message_age: Duration,
    /// Allowed clock difference for timestamps in the future.
    pub max_clock_skew: Duration,
    /// Upper bound for `retainUntil - timestamp` ("until the event ends").
    pub max_retention: Duration,
    /// How often presence, held positions and sessions are cleaned up.
    pub sweep_interval: Duration,
    /// Identities that have not signed in for this many days are deleted (SPEC.md §14).
    /// None keeps them until all data is deleted after the event.
    pub delete_inactive_after_days: Option<u32>,
    /// How often to look for them.
    pub inactive_sweep_interval: Duration,
    /// Lifetime of an authentication session; the client signs in again afterwards.
    pub session_lifetime: Duration,
    /// A session unused for this long expires early.
    pub session_idle_timeout: Duration,
    /// How long a sign-in challenge can be used (docs/CRYPTOGRAPHY.md, "Authentication").
    pub challenge_lifetime: Duration,
    /// Open challenges at most (protects memory against floods).
    pub max_open_challenges: usize,
    /// Header the reverse proxy puts the client address into (`CLIENT_ADDRESS_HEADER`, for
    /// example `X-Forwarded-For`); see `limits::client_address`. None: the connecting address.
    pub client_address_header: Option<String>,
    /// Authentication requests (challenges, registrations, sign-ins, sign-outs, deletions)
    /// per second and client address, with bursts up to `client_auth_burst`.
    pub client_auth_rate_per_second: f64,
    pub client_auth_burst: f64,
    /// The global ceiling for them, high enough that reaching it needs many addresses.
    pub auth_rate_per_second: f64,
    pub auth_burst: f64,
    /// Registrations per second and client address, and over all.
    pub client_register_rate_per_second: f64,
    pub client_register_burst: f64,
    pub register_rate_per_second: f64,
    pub register_burst: f64,
    /// Sign-ins (and challenges for a known identity) over all; per client address they
    /// use the authentication limit.
    pub sign_in_rate_per_second: f64,
    pub sign_in_burst: f64,
    /// Challenges for a known identity per second and identity, with bursts up to
    /// `sign_in_challenge_burst`; beyond that they count as anonymous challenges.
    pub sign_in_challenge_rate_per_second: f64,
    pub sign_in_challenge_burst: f64,
    /// Identities at most; registration fails beyond (protects memory and the database).
    pub max_identities: usize,
    /// Invitations created or redeemed per second and client address, and over all.
    pub client_invitation_rate_per_second: f64,
    pub client_invitation_burst: f64,
    pub invitation_rate_per_second: f64,
    pub invitation_burst: f64,
    /// New sessions per second and identity, with bursts up to `session_burst`.
    pub session_rate_per_second: f64,
    pub session_burst: f64,
    /// Client addresses tracked at once; more share one bucket (protects memory).
    pub max_client_buckets: usize,
    /// How long an invitation can be redeemed (SPEC.md §10: about five minutes).
    pub invitation_lifetime: Duration,
    /// After redemption, how long both sides have to confirm the friendship.
    pub invitation_completion: Duration,
    /// Open invitations at most (protects memory against floods).
    pub max_open_invitations: usize,
    /// Invitations created per identity per second, with bursts up to `invite_burst`.
    pub invite_rate_per_second: f64,
    pub invite_burst: f64,
    /// Redeemed invitations per identity (on either side) that are not confirmed yet; more
    /// are refused until these complete or expire.
    pub max_pending_invitations: usize,
    /// Redemptions per identity per second, with bursts up to `redeem_burst`.
    pub redeem_rate_per_second: f64,
    pub redeem_burst: f64,
    /// Short-code redemptions per second over all identities, with bursts up to
    /// `code_redeem_burst`. Identities are cheap to create, so this global limit is what
    /// keeps guessing a 40-bit code hopeless (docs/CRYPTOGRAPHY.md, "Link or short code").
    pub code_redeem_rate_per_second: f64,
    pub code_redeem_burst: f64,
    /// How long a new connection may take to send `hello`.
    pub hello_timeout: Duration,
    pub max_message_bytes: usize,
    pub max_envelopes_per_message: usize,
    pub max_ciphertext_bytes: usize,
    /// Location-key certificates kept per identity; a new one replaces the one that ends
    /// first.
    pub max_location_keys: usize,
    /// How far ahead a certificate's `notAfter` may be: the lifetime of a location key plus
    /// clock differences (docs/CRYPTOGRAPHY.md, "Location keys").
    pub location_key_max_ahead: Duration,
    /// New location keys per second per identity, with bursts up to `location_key_burst`.
    pub location_key_rate_per_second: f64,
    pub location_key_burst: f64,
    /// Profiles in one `PUT /profiles`: one per friend.
    pub max_profiles_per_request: usize,
    /// `PUT /profiles` requests per second per identity, with bursts up to `profile_burst`.
    pub profile_rate_per_second: f64,
    pub profile_burst: f64,
    /// Messages per second per connection, with bursts up to `rate_burst`.
    pub rate_per_second: f64,
    pub rate_burst: f64,
    /// Messages per second per identity over all its connections, with bursts up to
    /// `identity_rate_burst`.
    pub identity_rate_per_second: f64,
    pub identity_rate_burst: f64,
    /// Open connections per identity; a new one closes the one heard from longest ago.
    pub max_connections_per_identity: usize,
    /// Open WebSocket connections over all identities; more are refused.
    pub max_connections: usize,
    /// Queued messages per connection before a slow client is disconnected.
    pub outbox_capacity: usize,
    /// No new invitations are created or redeemed (`INVITATIONS_CLOSED`, SPEC.md §19 "Event
    /// shutdown", step 2). Friendships that exist keep working.
    pub invitations_closed: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            allowed_origins: vec!["http://localhost:3040".to_owned()],
            heartbeat_interval: Duration::from_secs(5),
            presence_ttl: Duration::from_secs(15),
            max_message_age: Duration::from_secs(15),
            max_clock_skew: Duration::from_secs(5),
            max_retention: Duration::from_secs(7 * 24 * 60 * 60),
            sweep_interval: Duration::from_secs(1),
            delete_inactive_after_days: Some(60),
            inactive_sweep_interval: Duration::from_secs(60 * 60),
            session_lifetime: Duration::from_secs(24 * 60 * 60),
            session_idle_timeout: Duration::from_secs(2 * 60 * 60),
            challenge_lifetime: Duration::from_secs(60),
            max_open_challenges: 10_000,
            client_address_header: None,
            // A sign-in takes two or three requests. Generous, because many people can share
            // one address (mobile carriers, the event network).
            client_auth_rate_per_second: 2.0,
            client_auth_burst: 60.0,
            auth_rate_per_second: 100.0,
            auth_burst: 500.0,
            // A person registers once per device.
            client_register_rate_per_second: 0.2,
            client_register_burst: 30.0,
            register_rate_per_second: 10.0,
            register_burst: 300.0,
            sign_in_rate_per_second: 100.0,
            sign_in_burst: 500.0,
            sign_in_challenge_rate_per_second: 1.0 / 60.0,
            sign_in_challenge_burst: 20.0,
            max_identities: 200_000,
            client_invitation_rate_per_second: 0.5,
            client_invitation_burst: 30.0,
            invitation_rate_per_second: 50.0,
            invitation_burst: 250.0,
            // The app signs in about once a day per device.
            session_rate_per_second: 1.0 / 60.0,
            session_burst: 20.0,
            max_client_buckets: 100_000,
            invitation_lifetime: Duration::from_secs(5 * 60),
            invitation_completion: Duration::from_secs(10 * 60),
            max_open_invitations: 10_000,
            // Enough to add a table of friends in one go; then one a minute.
            invite_rate_per_second: 1.0 / 60.0,
            invite_burst: 20.0,
            max_pending_invitations: 10,
            redeem_rate_per_second: 5.0 / 60.0,
            redeem_burst: 5.0,
            code_redeem_rate_per_second: 5.0,
            code_redeem_burst: 50.0,
            hello_timeout: Duration::from_secs(10),
            max_message_bytes: 64 * 1024,
            max_envelopes_per_message: 64,
            max_ciphertext_bytes: 4 * 1024,
            // The current key, the one before it while it is still valid, and room for a
            // device that lost its keys.
            max_location_keys: 4,
            location_key_max_ahead: Duration::from_secs(13 * 60 * 60 + 5 * 60),
            // A device makes one every 12 hours.
            location_key_rate_per_second: 1.0 / 3600.0,
            location_key_burst: 4.0,
            max_profiles_per_request: 64,
            // A change of name or avatar, and the upload for a friend who was just verified.
            profile_rate_per_second: 1.0 / 60.0,
            profile_burst: 6.0,
            rate_per_second: 10.0,
            rate_burst: 20.0,
            identity_rate_per_second: 20.0,
            identity_rate_burst: 40.0,
            // A phone and a laptop, a browser tab or two, and a connection that has not
            // timed out yet after a network change.
            max_connections_per_identity: 6,
            max_connections: 20_000,
            outbox_capacity: 256,
            invitations_closed: false,
        }
    }
}

impl Config {
    /// Rate and burst per client address.
    pub fn client_limit(&self, action: Action) -> (f64, f64) {
        match action {
            Action::Auth | Action::SignIn => {
                (self.client_auth_rate_per_second, self.client_auth_burst)
            }
            Action::Register => (
                self.client_register_rate_per_second,
                self.client_register_burst,
            ),
            Action::Invitation => (
                self.client_invitation_rate_per_second,
                self.client_invitation_burst,
            ),
        }
    }

    /// Rate and burst over all clients.
    pub fn global_limit(&self, action: Action) -> (f64, f64) {
        match action {
            Action::Auth => (self.auth_rate_per_second, self.auth_burst),
            Action::Register => (self.register_rate_per_second, self.register_burst),
            Action::SignIn => (self.sign_in_rate_per_second, self.sign_in_burst),
            Action::Invitation => (self.invitation_rate_per_second, self.invitation_burst),
        }
    }

    /// Reads `ALLOWED_ORIGINS` (comma-separated), `DELETE_INACTIVE_AFTER_DAYS` (`0`: never),
    /// `CLIENT_ADDRESS_HEADER` and `INVITATIONS_CLOSED` (`true` or `false`); everything else
    /// uses the defaults.
    pub fn from_env() -> Result<Self, String> {
        let mut config = Self::default();
        if let Ok(origins) = std::env::var("ALLOWED_ORIGINS") {
            config.allowed_origins = origins
                .split(',')
                .map(|origin| origin.trim().to_owned())
                .filter(|origin| !origin.is_empty())
                .collect();
        }
        if let Ok(days) = std::env::var("DELETE_INACTIVE_AFTER_DAYS") {
            let days: u32 = days.trim().parse().map_err(|_| {
                format!("DELETE_INACTIVE_AFTER_DAYS must be a number of days: {days}")
            })?;
            config.delete_inactive_after_days = (days > 0).then_some(days);
        }
        if let Ok(closed) = std::env::var("INVITATIONS_CLOSED") {
            config.invitations_closed = match closed.trim() {
                "true" | "1" => true,
                "false" | "0" | "" => false,
                other => return Err(format!("INVITATIONS_CLOSED must be true or false: {other}")),
            };
        }
        if let Ok(header) = std::env::var("CLIENT_ADDRESS_HEADER") {
            let header = header.trim();
            if !header.is_empty() {
                axum::http::HeaderName::try_from(header)
                    .map_err(|_| format!("CLIENT_ADDRESS_HEADER is not a header name: {header}"))?;
                config.client_address_header = Some(header.to_ascii_lowercase());
            }
        }
        Ok(config)
    }
}
