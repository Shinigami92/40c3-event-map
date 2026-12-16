//! Rate limits per client address, per identity and over all (docs/CRYPTOGRAPHY.md, "Rate
//! limits"). Identities are cheap, so limits per identity alone do not stop abuse, and a
//! single global limit lets one person block everyone: each request must pass the bucket of
//! its client address first, and only then takes from the global ceiling.
//!
//! Addresses are never stored: a bucket is keyed by a hash of the address group (IPv4 /32,
//! IPv6 /64) with a random key that lives only in this process, and dropped once it has
//! refilled.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex, MutexGuard};

use axum::extract::{ConnectInfo, FromRequestParts};
use axum::http::HeaderMap;
use axum::http::request::Parts;
use sha2::{Digest, Sha256};
use tokio::time::Instant;
use uuid::Uuid;

use crate::config::Config;
use crate::hub::Hub;

pub(crate) struct TokenBucket {
    tokens: f64,
    pub(crate) updated: Instant,
}

impl TokenBucket {
    pub(crate) fn full(burst: f64, now: Instant) -> Self {
        Self {
            tokens: burst,
            updated: now,
        }
    }

    /// Refills at `rate` per second up to `burst`, then takes a token if there is one.
    pub(crate) fn take(&mut self, rate: f64, burst: f64, now: Instant) -> bool {
        let elapsed = now.duration_since(self.updated).as_secs_f64();
        self.updated = now;
        self.tokens = (self.tokens + elapsed * rate).min(burst);
        if self.tokens < 1.0 {
            return false;
        }
        self.tokens -= 1.0;
        true
    }
}

/// What a request does, for the limits that apply to it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Action {
    /// Challenges, registrations, sign-ins, sign-outs and deletions.
    Auth,
    /// Creating and redeeming invitations.
    Invitation,
}

/// Keyed hash of an address group: identifies a bucket, but not the address.
type ClientKey = [u8; 16];

#[derive(Default)]
struct Buckets {
    global: HashMap<Action, TokenBucket>,
    clients: HashMap<(Action, ClientKey), TokenBucket>,
    /// Shared by new addresses while `clients` is full, so a flood of addresses can fill
    /// memory only up to the cap.
    overflow: HashMap<Action, TokenBucket>,
    /// Per identity, for new sessions.
    sessions: HashMap<Uuid, TokenBucket>,
}

pub struct Limits {
    key: [u8; 32],
    buckets: Mutex<Buckets>,
}

impl Limits {
    pub fn new() -> Self {
        Self {
            key: rand::random(),
            buckets: Mutex::new(Buckets::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Buckets> {
        self.buckets
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    fn client_key(&self, action: Action, ip: IpAddr) -> ClientKey {
        let mut hash = Sha256::new();
        hash.update(self.key);
        hash.update([action as u8]);
        hash.update(address_group(ip));
        let digest = hash.finalize();
        let mut key = [0; 16];
        key.copy_from_slice(&digest[..16]);
        key
    }

    /// Takes a token for `action` from the client's bucket, then from the global one. A
    /// request without a client address (see `ClientAddress`) meets the global limit only.
    pub fn admit(&self, config: &Config, client: Option<IpAddr>, action: Action) -> bool {
        let (rate, burst) = config.client_limit(action);
        let (global_rate, global_burst) = config.global_limit(action);
        let now = Instant::now();
        let key = client.map(|ip| self.client_key(action, ip));
        let mut buckets = self.lock();
        if let Some(key) = key {
            let full = buckets.clients.len() >= config.max_client_buckets;
            let bucket = if full && !buckets.clients.contains_key(&(action, key)) {
                buckets
                    .overflow
                    .entry(action)
                    .or_insert_with(|| TokenBucket::full(burst, now))
            } else {
                buckets
                    .clients
                    .entry((action, key))
                    .or_insert_with(|| TokenBucket::full(burst, now))
            };
            if !bucket.take(rate, burst, now) {
                return false;
            }
        }
        buckets
            .global
            .entry(action)
            .or_insert_with(|| TokenBucket::full(global_burst, now))
            .take(global_rate, global_burst, now)
    }

    /// Takes a token for a new session of `identity`. Counted only after the signature was
    /// checked, so nobody but the key holder can use up an identity's sessions.
    pub fn admit_session(&self, config: &Config, identity: Uuid) -> bool {
        let now = Instant::now();
        self.lock()
            .sessions
            .entry(identity)
            .or_insert_with(|| TokenBucket::full(config.session_burst, now))
            .take(config.session_rate_per_second, config.session_burst, now)
    }

    /// Drops buckets that have refilled: they would admit the same as new ones.
    pub fn sweep(&self, config: &Config, now: Instant) {
        let refilled = |rate: f64, burst: f64| std::time::Duration::from_secs_f64(burst / rate);
        let mut buckets = self.lock();
        buckets.clients.retain(|(action, _), bucket| {
            let (rate, burst) = config.client_limit(*action);
            now.duration_since(bucket.updated) < refilled(rate, burst)
        });
        let session_refill = refilled(config.session_rate_per_second, config.session_burst);
        buckets
            .sessions
            .retain(|_, bucket| now.duration_since(bucket.updated) < session_refill);
    }

    /// Number of client buckets (for tests).
    pub fn client_buckets(&self) -> usize {
        self.lock().clients.len()
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self::new()
    }
}

/// IPv4 addresses one by one; IPv6 by /64, the usual allocation for one household or
/// device, which an attacker can otherwise rotate through for free.
fn address_group(ip: IpAddr) -> [u8; 17] {
    let mut group = [0; 17];
    match ip.to_canonical() {
        IpAddr::V4(v4) => {
            group[0] = 4;
            group[1..5].copy_from_slice(&v4.octets());
        }
        IpAddr::V6(v6) => {
            group[0] = 6;
            group[1..9].copy_from_slice(&v6.octets()[..8]);
        }
    }
    group
}

/// The client address a request counts against.
///
/// With `header` (`CLIENT_ADDRESS_HEADER`, for example `X-Forwarded-For`), the last address
/// in it: the one the reverse proxy appended itself. Only set it if the server can be
/// reached through that proxy alone; otherwise clients could pick their own address.
///
/// Without it, the connecting address, except loopback: behind a proxy that does not pass
/// the address on, every request would come from the proxy and share one bucket, so then
/// only the global limit applies.
pub fn client_address(
    header: Option<&str>,
    headers: &HeaderMap,
    peer: Option<IpAddr>,
) -> Option<IpAddr> {
    if let Some(name) = header {
        let forwarded = headers
            .get_all(name)
            .iter()
            .next_back()
            .and_then(|value| value.to_str().ok())
            .and_then(|value| value.rsplit(',').next())
            .and_then(|value| value.trim().parse::<IpAddr>().ok());
        if forwarded.is_some() {
            return forwarded;
        }
    }
    peer.filter(|ip| !ip.to_canonical().is_loopback())
}

/// Extracts the client address (`client_address`) of a request.
pub struct ClientAddress(pub Option<IpAddr>);

impl FromRequestParts<Arc<Hub>> for ClientAddress {
    type Rejection = std::convert::Infallible;

    async fn from_request_parts(
        parts: &mut Parts,
        hub: &Arc<Hub>,
    ) -> Result<Self, Self::Rejection> {
        let peer = parts
            .extensions
            .get::<ConnectInfo<SocketAddr>>()
            .map(|info| info.0.ip());
        Ok(Self(client_address(
            hub.config().client_address_header.as_deref(),
            &parts.headers,
            peer,
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    #[test]
    fn groups_ipv6_by_64_and_ipv4_by_address() {
        assert_eq!(
            address_group(ip("2001:db8:1:2:aaaa::1")),
            address_group(ip("2001:db8:1:2:bbbb::2"))
        );
        assert_ne!(
            address_group(ip("2001:db8:1:2::1")),
            address_group(ip("2001:db8:1:3::1"))
        );
        assert_ne!(
            address_group(ip("192.0.2.1")),
            address_group(ip("192.0.2.2"))
        );
        assert_eq!(
            address_group(ip("::ffff:192.0.2.1")),
            address_group(ip("192.0.2.1"))
        );
    }

    #[test]
    fn trusts_only_the_last_forwarded_address() {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-forwarded-for",
            HeaderValue::from_static("203.0.113.9, 198.51.100.7"),
        );
        let proxy = Some(IpAddr::V4(Ipv4Addr::LOCALHOST));
        assert_eq!(
            client_address(Some("x-forwarded-for"), &headers, proxy),
            Some(ip("198.51.100.7"))
        );
        // Without the setting, the header is ignored: anyone could send it.
        assert_eq!(
            client_address(None, &headers, Some(ip("192.0.2.5"))),
            Some(ip("192.0.2.5"))
        );
    }

    #[test]
    fn loopback_without_a_forwarded_address_counts_only_globally() {
        let headers = HeaderMap::new();
        assert_eq!(
            client_address(None, &headers, Some(IpAddr::V6(Ipv6Addr::LOCALHOST))),
            None
        );
        assert_eq!(
            client_address(
                Some("x-forwarded-for"),
                &headers,
                Some(IpAddr::V4(Ipv4Addr::LOCALHOST))
            ),
            None
        );
    }

    #[tokio::test(start_paused = true)]
    async fn one_address_cannot_use_up_the_global_limit() {
        let config = Config::default();
        let limits = Limits::new();
        let attacker = Some(ip("203.0.113.1"));
        let mut admitted = 0;
        for _ in 0..10_000 {
            if limits.admit(&config, attacker, Action::Auth) {
                admitted += 1;
            }
        }
        let (_, burst) = config.client_limit(Action::Auth);
        assert_eq!(admitted, burst as usize);
        // Someone else still gets in.
        assert!(limits.admit(&config, Some(ip("198.51.100.1")), Action::Auth));
        // The attacker's /64 neighbours share its bucket.
        let v6 = Some(ip("2001:db8::1"));
        for _ in 0..10_000 {
            limits.admit(&config, v6, Action::Auth);
        }
        assert!(!limits.admit(&config, Some(ip("2001:db8::ffff")), Action::Auth));
    }

    #[tokio::test(start_paused = true)]
    async fn the_global_ceiling_still_holds_for_many_addresses() {
        let config = Config::default();
        let limits = Limits::new();
        let (_, global_burst) = config.global_limit(Action::Auth);
        let admitted = (0..u32::try_from(global_burst as usize * 2).unwrap())
            .filter(|i| {
                limits.admit(
                    &config,
                    Some(IpAddr::V4(Ipv4Addr::from(*i + 1))),
                    Action::Auth,
                )
            })
            .count();
        assert_eq!(admitted, global_burst as usize);
    }

    #[tokio::test(start_paused = true)]
    async fn caps_the_number_of_client_buckets() {
        let config = Config {
            max_client_buckets: 10,
            ..Config::default()
        };
        let limits = Limits::new();
        for i in 0..100u32 {
            limits.admit(
                &config,
                Some(IpAddr::V4(Ipv4Addr::from(i + 1))),
                Action::Invitation,
            );
        }
        assert_eq!(limits.client_buckets(), 10);
    }

    #[tokio::test(start_paused = true)]
    async fn forgets_buckets_once_refilled() {
        let config = Config::default();
        let limits = Limits::new();
        limits.admit(&config, Some(ip("192.0.2.1")), Action::Auth);
        assert_eq!(limits.client_buckets(), 1);
        tokio::time::advance(std::time::Duration::from_secs(3600)).await;
        limits.sweep(&config, Instant::now());
        assert_eq!(limits.client_buckets(), 0);
    }

    #[tokio::test(start_paused = true)]
    async fn limits_new_sessions_per_identity() {
        let config = Config::default();
        let limits = Limits::new();
        let identity = Uuid::new_v4();
        let admitted = (0..1000)
            .filter(|_| limits.admit_session(&config, identity))
            .count();
        assert_eq!(admitted, config.session_burst as usize);
        assert!(limits.admit_session(&config, Uuid::new_v4()));
    }
}
