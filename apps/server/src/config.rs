use std::time::Duration;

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
    /// Challenges, registrations and sign-ins per second, with bursts up to `auth_burst`.
    /// Global for now; per client address once the deployment's proxy setup is known.
    pub auth_rate_per_second: f64,
    pub auth_burst: f64,
    /// How long an invitation can be redeemed (SPEC.md §10: about five minutes).
    pub invitation_lifetime: Duration,
    /// After redemption, how long both sides have to confirm the friendship.
    pub invitation_completion: Duration,
    /// Open invitations at most (protects memory against floods).
    pub max_open_invitations: usize,
    /// Redemptions per identity per second, with bursts up to `redeem_burst`.
    pub redeem_rate_per_second: f64,
    pub redeem_burst: f64,
    /// Short-code redemptions per second over all identities, with bursts up to
    /// `code_redeem_burst`. Identities are cheap to create, so this global limit is what
    /// keeps guessing a 40-bit code hopeless (docs/CRYPTOGRAPHY.md, "Short code").
    pub code_redeem_rate_per_second: f64,
    pub code_redeem_burst: f64,
    pub max_message_bytes: usize,
    pub max_envelopes_per_message: usize,
    pub max_ciphertext_bytes: usize,
    /// Messages per second per connection, with bursts up to `rate_burst`.
    pub rate_per_second: f64,
    pub rate_burst: f64,
    /// Queued messages per connection before a slow client is disconnected.
    pub outbox_capacity: usize,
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
            auth_rate_per_second: 20.0,
            auth_burst: 100.0,
            invitation_lifetime: Duration::from_secs(5 * 60),
            invitation_completion: Duration::from_secs(10 * 60),
            max_open_invitations: 10_000,
            redeem_rate_per_second: 5.0 / 60.0,
            redeem_burst: 5.0,
            code_redeem_rate_per_second: 5.0,
            code_redeem_burst: 50.0,
            max_message_bytes: 64 * 1024,
            max_envelopes_per_message: 64,
            max_ciphertext_bytes: 4 * 1024,
            rate_per_second: 10.0,
            rate_burst: 20.0,
            outbox_capacity: 256,
        }
    }
}

impl Config {
    /// Reads `ALLOWED_ORIGINS` (comma-separated) and `DELETE_INACTIVE_AFTER_DAYS` (`0`:
    /// never); everything else uses the defaults.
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
        Ok(config)
    }
}
