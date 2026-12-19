//! Event map backend: identity metadata, friendships, permissions and encrypted relay.
//!
//! The relay (`/ws`) works on ciphertext only. Identities register and sign in by
//! challenge-response (`auth`, docs/CRYPTOGRAPHY.md) and become friends through invitations
//! (`friends`). With `DATABASE_URL`, identities and friendships are kept in PostgreSQL
//! (`store`); without it, in memory only. For local development the `dev-auth` feature adds
//! shortcuts.

pub mod auth;
pub mod config;
pub mod friends;
pub mod hub;
mod invitations;
pub mod limits;
pub mod location_keys;
pub mod profiles;
pub mod protocol;
pub mod revocations;
pub mod store;
mod ws;

use std::sync::Arc;

use axum::extract::Extension;
use axum::http::{HeaderValue, StatusCode, header};
use axum::response::Response;
use axum::{Json, Router, middleware, routing::get};
use serde::Serialize;
use sqlx::PgPool;

pub use config::Config;
pub use hub::Hub;
pub use ws::SESSION_COOKIE;

#[derive(Debug, Serialize, PartialEq, Eq)]
pub struct Health {
    pub status: &'static str,
}

/// Health check. Must never expose secrets, attendee data or infrastructure details.
async fn health() -> Json<Health> {
    Json(Health { status: "ok" })
}

/// How long the readiness check waits for the database.
const READY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(2);

/// Readiness (SPEC.md §19): the server can do its work, which with a database means that
/// the database answers. Like `/health`, it says nothing else: no versions, counts or
/// addresses. Memory stays authoritative while the database is down (`store`), so this is
/// for operators and container health checks, not a reason to stop serving.
async fn ready(Extension(database): Extension<Option<PgPool>>) -> (StatusCode, Json<Health>) {
    let reachable = match database {
        None => true,
        Some(pool) => tokio::time::timeout(
            READY_TIMEOUT,
            sqlx::query_scalar::<_, i32>("SELECT 1").fetch_one(&pool),
        )
        .await
        .is_ok_and(|result| result.is_ok()),
    };
    if reachable {
        (StatusCode::OK, Json(Health { status: "ready" }))
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(Health {
                status: "unavailable",
            }),
        )
    }
}

/// The API without a database (memory only, and tests).
pub fn router(hub: Arc<Hub>) -> Router {
    router_with_database(hub, None)
}

/// The API; `database` is what `/ready` checks.
pub fn router_with_database(hub: Arc<Hub>, database: Option<PgPool>) -> Router {
    let router = Router::new()
        .route("/health", get(health))
        .route("/ready", get(ready))
        .route("/ws", get(ws::upgrade))
        .merge(auth::routes())
        .merge(friends::routes())
        .merge(location_keys::routes())
        .merge(profiles::routes())
        .merge(revocations::routes());
    #[cfg(feature = "dev-auth")]
    let router = router.merge(dev::routes());
    router
        .with_state(hub)
        .layer(Extension(database))
        .layer(middleware::map_response(security_headers))
}

/// Headers on every API response (SPEC.md §15, docs/HARDENING.md "Security headers"): its
/// JSON is never a page, a frame, a script or a cached copy. HSTS comes from the reverse
/// proxy, which knows that the connection is HTTPS.
async fn security_headers(mut response: Response) -> Response {
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; frame-ancestors 'none'"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("no-referrer"),
    );
    headers
        .entry(header::CACHE_CONTROL)
        .or_insert(HeaderValue::from_static("no-store"));
    response
}

/// Runs the periodic cleanup (presence TTL, held-position expiry, inactive identities)
/// until the task is dropped.
pub async fn sweep_loop(hub: Arc<Hub>) {
    let config = hub.config();
    let mut interval = tokio::time::interval(config.sweep_interval);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut inactive_checked: Option<tokio::time::Instant> = None;
    loop {
        interval.tick().await;
        hub.sweep();
        let Some(days) = config.delete_inactive_after_days else {
            continue;
        };
        if inactive_checked.is_some_and(|at| at.elapsed() < config.inactive_sweep_interval) {
            continue;
        }
        inactive_checked = Some(tokio::time::Instant::now());
        let deleted = hub.delete_inactive(hub::today(), days);
        if deleted > 0 {
            // A count only: which identities is nobody's business.
            tracing::info!(deleted, days, "deleted identities unused for too long");
        }
    }
}

/// Development-only identities and friendships, so the client can be built against the
/// relay before the authentication protocol exists. Not compiled without `dev-auth`.
#[cfg(feature = "dev-auth")]
mod dev {
    use std::sync::Arc;

    use axum::extract::State;
    use axum::http::StatusCode;
    use axum::routing::post;
    use axum::{Json, Router};
    use axum_extra::extract::CookieJar;
    use axum_extra::extract::cookie::{Cookie, SameSite};
    use serde::{Deserialize, Serialize};
    use uuid::Uuid;

    use crate::hub::Hub;
    use crate::ws::SESSION_COOKIE;

    pub fn routes() -> Router<Arc<Hub>> {
        Router::new()
            .route("/dev/identities", post(create_identity))
            .route("/dev/friendships", post(befriend))
    }

    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct CreateIdentity {
        /// Recreate this identity (after a server restart) instead of a new one.
        identity_id: Option<Uuid>,
    }

    #[derive(Serialize)]
    #[serde(rename_all = "camelCase")]
    struct Created {
        identity_id: Uuid,
        /// For clients that cannot use the cookie: the development simulator opens one
        /// WebSocket per synthetic attendee from the same browser (`/ws?token=`).
        token: String,
    }

    /// Creates (or recreates) a synthetic identity and signs this browser in as it.
    async fn create_identity(
        State(hub): State<Arc<Hub>>,
        jar: CookieJar,
        body: Option<Json<CreateIdentity>>,
    ) -> Result<(CookieJar, Json<Created>), StatusCode> {
        let request = body.map(|Json(body)| body).unwrap_or_default();
        let identity_id = match request.identity_id {
            Some(id) => {
                hub.ensure_identity(id);
                id
            }
            None => hub.create_identity(),
        };
        let token = hub
            .issue_session(identity_id)
            .ok_or(StatusCode::INTERNAL_SERVER_ERROR)?;
        let cookie = Cookie::build((SESSION_COOKIE, token.clone()))
            .path("/")
            .http_only(true)
            .secure(true)
            .same_site(SameSite::Strict)
            .build();
        Ok((jar.add(cookie), Json(Created { identity_id, token })))
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Friendship {
        a: Uuid,
        b: Uuid,
        /// Whether both sides confirmed the safety number (SPEC.md §10). Unverified
        /// friendships exchange no locations. Default: verified.
        #[serde(default = "verified_by_default")]
        verified: bool,
    }

    fn verified_by_default() -> bool {
        true
    }

    async fn befriend(State(hub): State<Arc<Hub>>, Json(body): Json<Friendship>) -> StatusCode {
        if hub.befriend(body.a, body.b, body.verified) {
            StatusCode::NO_CONTENT
        } else {
            StatusCode::NOT_FOUND
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn app() -> Router {
        router(Arc::new(Hub::new(Config::default())))
    }

    #[tokio::test]
    async fn health_returns_ok() {
        let response = app()
            .oneshot(
                Request::builder()
                    .uri("/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json, serde_json::json!({ "status": "ok" }));
    }

    #[tokio::test]
    async fn ready_without_a_database() {
        let response = app()
            .oneshot(
                Request::builder()
                    .uri("/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json, serde_json::json!({ "status": "ready" }));
    }

    #[tokio::test]
    async fn not_ready_when_the_database_does_not_answer() {
        // Nothing listens on port 9 (discard): connecting fails at once.
        let pool = sqlx::postgres::PgPoolOptions::new()
            .acquire_timeout(std::time::Duration::from_millis(500))
            .connect_lazy("postgres://nobody:nothing@127.0.0.1:9/none")
            .unwrap();
        let app = router_with_database(Arc::new(Hub::new(Config::default())), Some(pool));
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/ready")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json, serde_json::json!({ "status": "unavailable" }));
    }

    #[tokio::test]
    async fn responses_carry_security_headers() {
        for uri in ["/health", "/nope"] {
            let response = app()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            let headers = response.headers();
            assert_eq!(
                headers[header::CONTENT_SECURITY_POLICY],
                "default-src 'none'; frame-ancestors 'none'"
            );
            assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
            assert_eq!(headers[header::REFERRER_POLICY], "no-referrer");
            assert_eq!(headers[header::CACHE_CONTROL], "no-store");
        }
    }

    #[tokio::test]
    async fn limits_sign_in_requests_per_client_address() {
        let config = Config {
            client_address_header: Some("x-forwarded-for".to_owned()),
            ..Config::default()
        };
        let burst = config.client_auth_burst as usize;
        let app = router(Arc::new(Hub::new(config)));
        let challenge = |address: &'static str| {
            Request::builder()
                .method("POST")
                .uri("/auth/challenge")
                .header("origin", "http://localhost:3040")
                .header("x-event-map", "1")
                // A client-supplied entry first: only the proxy's own (last) one counts.
                .header("x-forwarded-for", format!("10.9.9.9, {address}"))
                .body(Body::empty())
                .unwrap()
        };
        for _ in 0..burst {
            let response = app.clone().oneshot(challenge("203.0.113.7")).await.unwrap();
            assert_eq!(response.status(), StatusCode::OK);
        }
        let response = app.clone().oneshot(challenge("203.0.113.7")).await.unwrap();
        assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
        let response = app
            .clone()
            .oneshot(challenge("198.51.100.2"))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn unknown_routes_return_404() {
        let response = app()
            .oneshot(Request::builder().uri("/nope").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }

    #[cfg(feature = "dev-auth")]
    #[tokio::test]
    async fn dev_identity_sets_a_strict_session_cookie() {
        let hub = Arc::new(Hub::new(Config::default()));
        let response = router(Arc::clone(&hub))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/dev/identities")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let cookie = response.headers()["set-cookie"]
            .to_str()
            .unwrap()
            .to_owned();
        for attribute in ["HttpOnly", "Secure", "SameSite=Strict"] {
            assert!(cookie.contains(attribute), "{cookie}");
        }
        let token = cookie
            .strip_prefix(&format!("{SESSION_COOKIE}="))
            .and_then(|rest| rest.split(';').next())
            .unwrap();
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            hub.authenticate(token).map(|id| id.to_string()),
            json["identityId"].as_str().map(str::to_owned)
        );
    }

    #[cfg(not(feature = "dev-auth"))]
    #[tokio::test]
    async fn dev_routes_are_absent_by_default() {
        let response = app()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/dev/identities")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND);
    }
}
