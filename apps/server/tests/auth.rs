//! Registration and sign-in over HTTP (docs/CRYPTOGRAPHY.md, "Authentication").

use std::sync::Arc;

use axum::Router;
use axum::body::Body;
use axum::http::{Request, StatusCode};
use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use ed25519_dalek::{Signer as _, SigningKey};
use event_map_server::auth::{login_message, register_message, revoke_message, verify};
use event_map_server::hub::{IdentityKeys, LocationKey};
use event_map_server::location_keys::certificate_bytes;
use event_map_server::{Config, Hub, SESSION_COOKIE};
use http_body_util::BodyExt as _;
use serde_json::{Value, json};
use sha2::{Digest as _, Sha256};
use tower::ServiceExt as _;
use uuid::Uuid;

const ORIGIN: &str = "http://localhost:3040";

fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

struct Response {
    status: StatusCode,
    cookie: Option<String>,
    body: Value,
}

async fn call(app: &Router, method: &str, path: &str, body: Option<Value>, csrf: bool) -> Response {
    call_with(app, method, path, body, csrf, ORIGIN, None).await
}

async fn call_with(
    app: &Router,
    method: &str,
    path: &str,
    body: Option<Value>,
    csrf: bool,
    origin: &str,
    cookie: Option<&str>,
) -> Response {
    let mut request = Request::builder()
        .method(method)
        .uri(path)
        .header("origin", origin)
        .header("content-type", "application/json");
    if csrf {
        request = request.header("x-event-map", "1");
    }
    if let Some(token) = cookie {
        request = request.header("cookie", format!("{SESSION_COOKIE}={token}"));
    }
    let body = body.map_or_else(Body::empty, |b| Body::from(b.to_string()));
    let response = app
        .clone()
        .oneshot(request.body(body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let cookie = response
        .headers()
        .get("set-cookie")
        .map(|v| v.to_str().unwrap().to_owned());
    let bytes = response.into_body().collect().await.unwrap().to_bytes();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    Response {
        status,
        cookie,
        body,
    }
}

/// Browsers ignore a removal of a `__Host-` cookie that lacks `Secure` or `Path=/`.
fn assert_removes_session_cookie(cookie: Option<&str>) {
    let cookie = cookie.expect("a Set-Cookie that removes the session");
    assert!(
        cookie.starts_with(&format!("{SESSION_COOKIE}=;")),
        "{cookie}"
    );
    for attribute in [
        "Secure",
        "HttpOnly",
        "SameSite=Strict",
        "Path=/",
        "Max-Age=0",
    ] {
        assert!(
            cookie.contains(attribute),
            "{attribute} missing in {cookie}"
        );
    }
    assert!(!cookie.contains("Domain"), "{cookie}");
}

fn token_of(cookie: &str) -> &str {
    cookie
        .strip_prefix(&format!("{SESSION_COOKIE}="))
        .and_then(|rest| rest.split(';').next())
        .unwrap()
}

struct Identity {
    id: Uuid,
    key: SigningKey,
    encryption: [u8; 32],
}

impl Identity {
    fn new(seed: u8) -> Self {
        Self {
            id: Uuid::new_v4(),
            key: SigningKey::from_bytes(&[seed; 32]),
            encryption: [seed.wrapping_add(1); 32],
        }
    }

    fn keys(&self) -> IdentityKeys {
        IdentityKeys {
            signing: self.key.verifying_key().to_bytes(),
            encryption: self.encryption,
        }
    }
}

async fn challenge(app: &Router) -> (String, [u8; 32]) {
    let response = call(app, "POST", "/auth/challenge", None, true).await;
    assert_eq!(response.status, StatusCode::OK);
    let nonce: [u8; 32] = URL_SAFE_NO_PAD
        .decode(response.body["nonce"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    (
        response.body["challengeId"].as_str().unwrap().to_owned(),
        nonce,
    )
}

async fn register(app: &Router, identity: &Identity) -> Response {
    let (challenge_id, nonce) = challenge(app).await;
    let message = register_message(ORIGIN, &nonce, identity.id, &identity.keys());
    let body = json!({
        "identityId": identity.id,
        "signingKey": b64(&identity.keys().signing),
        "encryptionKey": b64(&identity.encryption),
        "challengeId": challenge_id,
        "signature": b64(&identity.key.sign(&message).to_bytes()),
    });
    call(app, "POST", "/auth/register", Some(body), true).await
}

fn app() -> (Arc<Hub>, Router) {
    app_with(Config::default())
}

fn app_with(config: Config) -> (Arc<Hub>, Router) {
    let hub = Arc::new(Hub::new(config));
    (Arc::clone(&hub), event_map_server::router(hub))
}

/// Signatures that lenient Ed25519 implementations accept (Chromium and WebKit do for the
/// small-order keys); `verify` must refuse every one (docs/CRYPTOGRAPHY.md, "Signature
/// verification").
#[test]
fn shared_negative_vectors_fail() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../packages/crypto/test-vectors/v1.json"
    ))
    .unwrap();
    let cases = vectors["ed25519Negative"]["cases"].as_array().unwrap();
    assert_eq!(cases.len(), 5);
    let bytes = |v: &Value| URL_SAFE_NO_PAD.decode(v.as_str().unwrap()).unwrap();
    for case in cases {
        let message: Vec<u8> = (0..case["message"].as_str().unwrap().len())
            .step_by(2)
            .map(|i| u8::from_str_radix(&case["message"].as_str().unwrap()[i..i + 2], 16).unwrap())
            .collect();
        let key: [u8; 32] = bytes(&case["signingKey"]).try_into().unwrap();
        let signature: [u8; 64] = bytes(&case["signature"]).try_into().unwrap();
        assert!(
            !verify(&key, &message, &signature),
            "{}",
            case["description"]
        );
    }
}

#[test]
fn shared_test_vectors_verify() {
    let vectors: Value = serde_json::from_str(include_str!(
        "../../../packages/crypto/test-vectors/v1.json"
    ))
    .unwrap();
    let alice = &vectors["alice"];
    let auth = &vectors["auth"];
    let bytes = |v: &Value| URL_SAFE_NO_PAD.decode(v.as_str().unwrap()).unwrap();
    let id: Uuid = alice["identityId"].as_str().unwrap().parse().unwrap();
    let keys = IdentityKeys {
        signing: bytes(&alice["signingKey"]).try_into().unwrap(),
        encryption: bytes(&alice["encryptionKey"]).try_into().unwrap(),
    };
    let nonce: [u8; 32] = bytes(&auth["nonce"]).try_into().unwrap();
    let origin = auth["origin"].as_str().unwrap();

    let register = register_message(origin, &nonce, id, &keys);
    let login = login_message(origin, &nonce, id);
    let hex = |b: &[u8]| b.iter().map(|x| format!("{x:02x}")).collect::<String>();
    assert_eq!(hex(&register), auth["registerMessage"].as_str().unwrap());
    assert_eq!(hex(&login), auth["loginMessage"].as_str().unwrap());
    let signature = |v: &Value| -> [u8; 64] { bytes(v).try_into().unwrap() };
    assert!(verify(
        &keys.signing,
        &register,
        &signature(&auth["registerSignature"])
    ));
    assert!(verify(
        &keys.signing,
        &login,
        &signature(&auth["loginSignature"])
    ));
    assert!(!verify(
        &keys.signing,
        &login,
        &signature(&auth["registerSignature"])
    ));
}

#[tokio::test]
async fn registers_signs_in_and_out() {
    let (hub, app) = app();
    let alice = Identity::new(7);
    let registered = register(&app, &alice).await;
    assert_eq!(registered.status, StatusCode::OK);
    assert_eq!(registered.body["identityId"], json!(alice.id));
    let cookie = registered.cookie.unwrap();
    for attribute in ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"] {
        assert!(cookie.contains(attribute), "{cookie}");
    }
    assert!(cookie.starts_with("__Host-session="));
    assert_eq!(hub.identity_keys(alice.id), Some(alice.keys()));

    // Sign in again later, with a new challenge.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice.key.sign(&login_message(ORIGIN, &nonce, alice.id));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    let login = call(&app, "POST", "/auth/login", Some(body), true).await;
    assert_eq!(login.status, StatusCode::OK);
    let token = token_of(login.cookie.as_deref().unwrap()).to_owned();

    let session = call_with(
        &app,
        "GET",
        "/auth/session",
        None,
        false,
        ORIGIN,
        Some(&token),
    )
    .await;
    assert_eq!(session.status, StatusCode::OK);
    assert_eq!(session.body["identityId"], json!(alice.id));

    let logout = call_with(
        &app,
        "POST",
        "/auth/logout",
        None,
        true,
        ORIGIN,
        Some(&token),
    )
    .await;
    assert_eq!(logout.status, StatusCode::NO_CONTENT);
    assert_removes_session_cookie(logout.cookie.as_deref());
    let after = call_with(
        &app,
        "GET",
        "/auth/session",
        None,
        false,
        ORIGIN,
        Some(&token),
    )
    .await;
    assert_eq!(after.status, StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn challenges_are_single_use_even_after_a_failed_attempt() {
    let (_, app) = app();
    let alice = Identity::new(1);
    assert_eq!(register(&app, &alice).await.status, StatusCode::OK);
    let (challenge_id, nonce) = challenge(&app).await;
    let message = login_message(ORIGIN, &nonce, alice.id);
    let good = b64(&alice.key.sign(&message).to_bytes());
    let bad = b64(&Identity::new(2).key.sign(&message).to_bytes());
    let attempt = |signature: String| json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": signature });
    let wrong = call(&app, "POST", "/auth/login", Some(attempt(bad)), true).await;
    assert_eq!(wrong.status, StatusCode::UNAUTHORIZED);
    // The challenge is gone: the correct signature is now useless too (no replay, no retry).
    let replay = call(&app, "POST", "/auth/login", Some(attempt(good)), true).await;
    assert_eq!(replay.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn signatures_are_bound_to_the_origin_and_the_purpose() {
    let mut config = Config::default();
    config
        .allowed_origins
        .push("https://other.example".to_owned());
    let app = event_map_server::router(Arc::new(Hub::new(config)));
    let alice = Identity::new(3);
    assert_eq!(register(&app, &alice).await.status, StatusCode::OK);

    // Signed for another origin.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice
        .key
        .sign(&login_message("https://other.example", &nonce, alice.id));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    assert_eq!(
        call(&app, "POST", "/auth/login", Some(body), true)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );

    // A registration signature used to sign in.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice
        .key
        .sign(&register_message(ORIGIN, &nonce, alice.id, &alice.keys()));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    assert_eq!(
        call(&app, "POST", "/auth/login", Some(body), true)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}

#[tokio::test]
async fn anonymous_challenges_cannot_keep_existing_identities_out() {
    let (_, app) = app_with(Config {
        auth_burst: 2.0,
        auth_rate_per_second: 0.001,
        ..Config::default()
    });
    let alice = Identity::new(30);
    assert_eq!(register(&app, &alice).await.status, StatusCode::OK);
    // Someone uses up the anonymous challenges.
    while call(&app, "POST", "/auth/challenge", None, true)
        .await
        .status
        == StatusCode::OK
    {}
    let anonymous = call(&app, "POST", "/auth/challenge", None, true).await;
    assert_eq!(anonymous.status, StatusCode::TOO_MANY_REQUESTS);
    // An unknown identity counts as anonymous.
    let unknown = json!({ "identityId": Uuid::new_v4() });
    let unknown = call(&app, "POST", "/auth/challenge", Some(unknown), true).await;
    assert_eq!(unknown.status, StatusCode::TOO_MANY_REQUESTS);

    // Alice still signs in.
    let request = json!({ "identityId": alice.id });
    let response = call(&app, "POST", "/auth/challenge", Some(request), true).await;
    assert_eq!(response.status, StatusCode::OK);
    let nonce: [u8; 32] = URL_SAFE_NO_PAD
        .decode(response.body["nonce"].as_str().unwrap())
        .unwrap()
        .try_into()
        .unwrap();
    let signature = alice.key.sign(&login_message(ORIGIN, &nonce, alice.id));
    let body = json!({
        "identityId": alice.id,
        "challengeId": response.body["challengeId"],
        "signature": b64(&signature.to_bytes()),
    });
    let login = call(&app, "POST", "/auth/login", Some(body), true).await;
    assert_eq!(login.status, StatusCode::OK);

    let malformed = json!({ "identityId": "not a uuid" });
    let malformed = call(&app, "POST", "/auth/challenge", Some(malformed), true).await;
    assert_eq!(malformed.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn refuses_registrations_beyond_the_identity_cap() {
    let (_, app) = app_with(Config {
        max_identities: 1,
        ..Config::default()
    });
    assert_eq!(
        register(&app, &Identity::new(31)).await.status,
        StatusCode::OK
    );
    assert_eq!(
        register(&app, &Identity::new(32)).await.status,
        StatusCode::SERVICE_UNAVAILABLE
    );
}

#[tokio::test]
async fn rejects_cross_site_requests_and_duplicates() {
    let (_, app) = app();
    let missing_header = call(&app, "POST", "/auth/challenge", None, false).await;
    assert_eq!(missing_header.status, StatusCode::FORBIDDEN);
    let foreign = call_with(
        &app,
        "POST",
        "/auth/challenge",
        None,
        true,
        "https://evil.example",
        None,
    )
    .await;
    assert_eq!(foreign.status, StatusCode::FORBIDDEN);

    let alice = Identity::new(4);
    assert_eq!(register(&app, &alice).await.status, StatusCode::OK);
    // Same ID again, even with valid keys: taken.
    let again = Identity {
        id: alice.id,
        ..Identity::new(5)
    };
    assert_eq!(register(&app, &again).await.status, StatusCode::CONFLICT);

    // Proof of possession: a registration signed with a different key fails.
    let (challenge_id, nonce) = challenge(&app).await;
    let mallory = Identity::new(6);
    let message = register_message(ORIGIN, &nonce, mallory.id, &mallory.keys());
    let body = json!({
        "identityId": mallory.id,
        "signingKey": b64(&mallory.keys().signing),
        "encryptionKey": b64(&mallory.encryption),
        "challengeId": challenge_id,
        "signature": b64(&alice.key.sign(&message).to_bytes()),
    });
    assert_eq!(
        call(&app, "POST", "/auth/register", Some(body), true)
            .await
            .status,
        StatusCode::UNAUTHORIZED
    );
}

// ------------------------------------------------------------------ invitations and friends

/// Registers and returns the session token.
async fn signed_in(app: &Router, identity: &Identity) -> String {
    let response = register(app, identity).await;
    assert_eq!(response.status, StatusCode::OK);
    token_of(&response.cookie.unwrap()).to_owned()
}

/// Creates an invitation as the app does: it draws the token and sends only its hash. The
/// token is added to the returned body as `token`, for the tests to redeem it.
async fn invite(app: &Router, session: &str) -> Response {
    let token: [u8; 32] = rand::random();
    let hash: [u8; 32] = Sha256::digest(token).into();
    let body = Some(json!({ "tokenHash": b64(&hash) }));
    let mut created = as_user(app, session, "POST", "/invitations", body).await;
    if created.status == StatusCode::OK {
        assert_eq!(
            created.body.get("token"),
            None,
            "the server never knows the token"
        );
        created.body["token"] = json!(b64(&token));
    }
    created
}

async fn as_user(
    app: &Router,
    token: &str,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> Response {
    call_with(app, method, path, body, true, ORIGIN, Some(token)).await
}

#[tokio::test]
async fn qr_invitation_verified_in_both_directions() {
    let (_, app) = app();
    let (alice, bob) = (Identity::new(10), Identity::new(11));
    let (a, b) = (signed_in(&app, &alice).await, signed_in(&app, &bob).await);

    let created = invite(&app, &a).await;
    assert_eq!(created.status, StatusCode::OK);
    let id = created.body["invitationId"].as_str().unwrap().to_owned();
    let token = created.body["token"].as_str().unwrap().to_owned();
    assert_eq!(created.body["code"].as_str().unwrap().len(), 8);

    // Alice sees nobody yet.
    let waiting = as_user(&app, &a, "GET", &format!("/invitations/{id}"), None).await;
    assert_eq!(waiting.body["peer"], Value::Null);

    // Bob redeems and gets Alice's keys to check against the scanned fingerprint.
    let redeemed = as_user(
        &app,
        &b,
        "POST",
        "/invitations/redeem",
        Some(json!({ "token": token })),
    )
    .await;
    assert_eq!(redeemed.status, StatusCode::OK);
    assert_eq!(redeemed.body["inviter"], json!(false));
    assert_eq!(redeemed.body["peer"]["identityId"], json!(alice.id));
    assert_eq!(
        redeemed.body["peer"]["signingKey"],
        json!(b64(&alice.keys().signing))
    );

    // Single use.
    let again = as_user(
        &app,
        &b,
        "POST",
        "/invitations/redeem",
        Some(json!({ "token": token })),
    )
    .await;
    assert_eq!(again.status, StatusCode::NOT_FOUND);

    // Redeeming alone tells Alice nothing about Bob: opening a link must not reveal the
    // opener (SPEC.md §10). She cannot confirm yet either.
    let unseen = as_user(&app, &a, "GET", &format!("/invitations/{id}"), None).await;
    assert_eq!(unseen.status, StatusCode::OK);
    assert_eq!(unseen.body["peer"], Value::Null);
    let confirm = json!({ "keyVerified": true });
    let early = as_user(
        &app,
        &a,
        "POST",
        &format!("/invitations/{id}/confirm"),
        Some(confirm.clone()),
    )
    .await;
    assert_ne!(early.status, StatusCode::OK);

    // A third person learns nothing about it.
    let carol = signed_in(&app, &Identity::new(12)).await;
    let nosy = as_user(&app, &carol, "GET", &format!("/invitations/{id}"), None).await;
    assert_eq!(nosy.status, StatusCode::NOT_FOUND);

    // Bob accepts first; only then does Alice see his keys (to check against his response QR).
    let first = as_user(
        &app,
        &b,
        "POST",
        &format!("/invitations/{id}/confirm"),
        Some(confirm.clone()),
    )
    .await;
    assert_eq!(first.body["completed"], json!(false));
    assert!(
        as_user(&app, &b, "GET", "/friends", None)
            .await
            .body
            .as_array()
            .unwrap()
            .is_empty()
    );
    let seen = as_user(&app, &a, "GET", &format!("/invitations/{id}"), None).await;
    assert_eq!(seen.body["peer"]["identityId"], json!(bob.id));
    assert_eq!(
        seen.body["peer"]["encryptionKey"],
        json!(b64(&bob.encryption))
    );
    let second = as_user(
        &app,
        &a,
        "POST",
        &format!("/invitations/{id}/confirm"),
        Some(confirm),
    )
    .await;
    assert_eq!(second.body["completed"], json!(true));
    let done = as_user(&app, &a, "GET", &format!("/invitations/{id}"), None).await;
    assert_eq!(done.body["completed"], json!(true));

    let friends = as_user(&app, &a, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["identity"]["identityId"], json!(bob.id));
    assert_eq!(friends[0]["verifiedByMe"], json!(true));
    assert_eq!(friends[0]["verifiedByThem"], json!(true));
}

#[tokio::test]
async fn short_code_friendship_stays_unverified_until_both_compare() {
    let (_, app) = app();
    let (alice, bob) = (Identity::new(20), Identity::new(21));
    let (a, b) = (signed_in(&app, &alice).await, signed_in(&app, &bob).await);
    let created = invite(&app, &a).await;
    let id = created.body["invitationId"].as_str().unwrap().to_owned();
    let code = created.body["code"].as_str().unwrap().to_lowercase();
    let typed = format!("{}-{}", &code[..4], &code[4..]);
    let redeemed = as_user(
        &app,
        &b,
        "POST",
        "/invitations/redeem",
        Some(json!({ "code": typed })),
    )
    .await;
    assert_eq!(redeemed.status, StatusCode::OK, "{:?}", redeemed.body);
    // The redeemer accepts first; the inviter sees them only then.
    let confirm = json!({ "keyVerified": false });
    as_user(
        &app,
        &b,
        "POST",
        &format!("/invitations/{id}/confirm"),
        Some(confirm.clone()),
    )
    .await;
    as_user(
        &app,
        &a,
        "POST",
        &format!("/invitations/{id}/confirm"),
        Some(confirm),
    )
    .await;

    let friend = |token: String| {
        let app = app.clone();
        async move { as_user(&app, &token, "GET", "/friends", None).await.body[0].clone() }
    };
    assert_eq!(friend(a.clone()).await["verifiedByMe"], json!(false));

    // Safety numbers compared in person: each side marks the other verified.
    let verify = as_user(
        &app,
        &a,
        "POST",
        &format!("/friends/{}/verify", bob.id),
        None,
    )
    .await;
    assert_eq!(verify.status, StatusCode::NO_CONTENT);
    let from_bob = friend(b.clone()).await;
    assert_eq!(
        (
            from_bob["verifiedByMe"].clone(),
            from_bob["verifiedByThem"].clone()
        ),
        (json!(false), json!(true))
    );
    as_user(
        &app,
        &b,
        "POST",
        &format!("/friends/{}/verify", alice.id),
        None,
    )
    .await;
    assert_eq!(friend(b.clone()).await["verifiedByMe"], json!(true));

    // Removing ends it for both.
    let removed = as_user(&app, &b, "DELETE", &format!("/friends/{}", alice.id), None).await;
    assert_eq!(removed.status, StatusCode::NO_CONTENT);
    assert_eq!(friend(a).await, Value::Null);
}

#[tokio::test]
async fn invitation_misuse_is_refused() {
    let (_, app) = app();
    let (alice, bob) = (Identity::new(30), Identity::new(31));
    let (a, b) = (signed_in(&app, &alice).await, signed_in(&app, &bob).await);

    // No session, no CSRF header.
    let body = || Some(json!({ "tokenHash": b64(&[7; 32]) }));
    let anonymous = call(&app, "POST", "/invitations", body(), true).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    let forged = call_with(
        &app,
        "POST",
        "/invitations",
        body(),
        false,
        ORIGIN,
        Some(&a),
    )
    .await;
    assert_eq!(forged.status, StatusCode::FORBIDDEN);

    // The hash must be 32 bytes; a token cannot be sent instead, and a hash in use is refused.
    for bad in [
        json!({ "tokenHash": "short" }),
        json!({ "token": b64(&[7; 32]) }),
    ] {
        let refused = as_user(&app, &a, "POST", "/invitations", Some(bad)).await;
        assert!(refused.status.is_client_error(), "{}", refused.status);
    }
    let taken = as_user(&app, &a, "POST", "/invitations", body()).await;
    assert_eq!(taken.status, StatusCode::OK);
    let copied = as_user(&app, &b, "POST", "/invitations", body()).await;
    assert_eq!(copied.status, StatusCode::CONFLICT);

    // Own invitation.
    let first = invite(&app, &a).await;
    let old_token = first.body["token"].as_str().unwrap().to_owned();
    let own = as_user(
        &app,
        &a,
        "POST",
        "/invitations/redeem",
        Some(json!({ "token": old_token })),
    )
    .await;
    assert_eq!(own.status, StatusCode::UNPROCESSABLE_ENTITY);

    // Regenerating invalidates the old QR code.
    let second = invite(&app, &a).await;
    let stale = as_user(
        &app,
        &b,
        "POST",
        "/invitations/redeem",
        Some(json!({ "token": old_token })),
    )
    .await;
    assert_eq!(stale.status, StatusCode::NOT_FOUND);

    // Declined by the invitee: gone for both.
    let token = second.body["token"].as_str().unwrap().to_owned();
    let id = second.body["invitationId"].as_str().unwrap().to_owned();
    as_user(
        &app,
        &b,
        "POST",
        "/invitations/redeem",
        Some(json!({ "token": token })),
    )
    .await;
    let declined = as_user(&app, &b, "DELETE", &format!("/invitations/{id}"), None).await;
    assert_eq!(declined.status, StatusCode::NO_CONTENT);
    let gone = as_user(&app, &a, "GET", &format!("/invitations/{id}"), None).await;
    assert_eq!(gone.status, StatusCode::NOT_FOUND);

    // Guessing codes: a few attempts, then the identity is slowed down.
    let mut statuses = Vec::new();
    for _ in 0..6 {
        let guess = as_user(
            &app,
            &b,
            "POST",
            "/invitations/redeem",
            Some(json!({ "code": "ZZZZZZZZ" })),
        )
        .await;
        statuses.push(guess.status);
    }
    assert_eq!(
        statuses.last(),
        Some(&StatusCode::TOO_MANY_REQUESTS),
        "{statuses:?}"
    );

    // Exactly one of token and code.
    let both = as_user(
        &app,
        &a,
        "POST",
        "/invitations/redeem",
        Some(json!({ "token": "x", "code": "y" })),
    )
    .await;
    assert_eq!(both.status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn invitations_are_limited_per_identity() {
    let (_, app) = app_with(Config {
        invite_burst: 3.0,
        max_pending_invitations: 2,
        ..Config::default()
    });
    let people: Vec<Identity> = (40..44).map(Identity::new).collect();
    let mut sessions = Vec::new();
    for person in &people {
        sessions.push(signed_in(&app, person).await);
    }
    let [alice, bob, carol, dave] = &sessions[..] else {
        unreachable!()
    };
    let create = |session: &String| {
        let session = session.clone();
        let app = app.clone();
        async move { invite(&app, &session).await }
    };
    let redeem = |session: &String, invitation: &Response| {
        let token = invitation.body["token"].as_str().unwrap().to_owned();
        let session = session.clone();
        let app = app.clone();
        async move {
            let body = Some(json!({ "token": token }));
            as_user(&app, &session, "POST", "/invitations/redeem", body)
                .await
                .status
        }
    };

    // Bob redeems invitations from Alice and Carol, and confirms none: two pending.
    let from_alice = create(alice).await;
    assert_eq!(redeem(bob, &from_alice).await, StatusCode::OK);
    let from_carol = create(carol).await;
    assert_eq!(redeem(bob, &from_carol).await, StatusCode::OK);
    // A third is refused for Bob, as redeemer or as inviter, but not for Dave.
    let from_dave = create(dave).await;
    assert_eq!(redeem(bob, &from_dave).await, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(create(bob).await.status, StatusCode::TOO_MANY_REQUESTS);
    // Declining one frees a place.
    let id = from_alice.body["invitationId"].as_str().unwrap();
    let declined = as_user(&app, bob, "DELETE", &format!("/invitations/{id}"), None).await;
    assert_eq!(declined.status, StatusCode::NO_CONTENT);
    assert_eq!(redeem(bob, &from_dave).await, StatusCode::OK);

    // Creating: a burst, then one a minute. Replaced invitations count too.
    for _ in 0..2 {
        assert_eq!(create(alice).await.status, StatusCode::OK);
    }
    assert_eq!(create(alice).await.status, StatusCode::TOO_MANY_REQUESTS);
    assert_eq!(create(dave).await.status, StatusCode::OK);
}

#[tokio::test]
async fn permissions_and_the_global_switch() {
    let (hub, app) = app();
    let (alice, bob) = (Identity::new(40), Identity::new(41));
    let (a, _) = (signed_in(&app, &alice).await, signed_in(&app, &bob).await);
    assert!(hub.befriend(alice.id, bob.id, true));

    let friends = as_user(&app, &a, "GET", "/friends", None).await.body;
    assert_eq!(
        friends[0]["permissions"],
        json!({
            "shareMyLocation": true,
            "allowViewingTheirLocation": true,
            "shareOnlyWhileActive": false,
            "locationPrecision": "precise",
        })
    );

    let changed = json!({
        "shareMyLocation": true,
        "allowViewingTheirLocation": false,
        "shareOnlyWhileActive": true,
        "locationPrecision": "approximate",
    });
    let path = format!("/friends/{}/permissions", bob.id);
    let put = as_user(&app, &a, "PUT", &path, Some(changed.clone())).await;
    assert_eq!(put.status, StatusCode::NO_CONTENT);
    let friends = as_user(&app, &a, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["permissions"], changed);

    // Not a friend, and a body with unknown fields.
    let stranger = format!("/friends/{}/permissions", Uuid::new_v4());
    assert_eq!(
        as_user(&app, &a, "PUT", &stranger, Some(changed))
            .await
            .status,
        StatusCode::NOT_FOUND
    );
    let sloppy = json!({ "shareMyLocation": true, "everything": true });
    assert_eq!(
        as_user(&app, &a, "PUT", &path, Some(sloppy)).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );

    // The global switch.
    assert_eq!(
        as_user(&app, &a, "GET", "/sharing", None).await.body,
        json!({ "active": true })
    );
    let stop = as_user(
        &app,
        &a,
        "PUT",
        "/sharing",
        Some(json!({ "active": false })),
    )
    .await;
    assert_eq!(stop.body, json!({ "active": false }));
    assert_eq!(hub.sharing(alice.id), Some(false));
    let forged = call_with(
        &app,
        "PUT",
        "/sharing",
        Some(json!({ "active": true })),
        false,
        ORIGIN,
        Some(&a),
    )
    .await;
    assert_eq!(forged.status, StatusCode::FORBIDDEN);
    assert_eq!(hub.sharing(alice.id), Some(false));
}

#[tokio::test]
async fn deleting_an_identity() {
    let (hub, app) = app();
    let (alice, bob) = (Identity::new(50), Identity::new(51));
    let (a, b) = (signed_in(&app, &alice).await, signed_in(&app, &bob).await);
    assert!(hub.befriend(alice.id, bob.id, true));
    let invitation = invite(&app, &a).await;
    let code = invitation.body["code"].as_str().unwrap().to_owned();

    // Needs the CSRF header and a session.
    let forged = call_with(
        &app,
        "DELETE",
        "/auth/identity",
        None,
        false,
        ORIGIN,
        Some(&a),
    )
    .await;
    assert_eq!(forged.status, StatusCode::FORBIDDEN);
    let anonymous = call(&app, "DELETE", "/auth/identity", None, true).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    assert!(hub.identity_keys(alice.id).is_some());

    let deleted = as_user(&app, &a, "DELETE", "/auth/identity", None).await;
    assert_eq!(deleted.status, StatusCode::NO_CONTENT);
    assert_removes_session_cookie(deleted.cookie.as_deref());
    assert_eq!(hub.identity_keys(alice.id), None);
    assert_eq!(
        as_user(&app, &a, "GET", "/auth/session", None).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        as_user(&app, &b, "GET", "/friends", None).await.body,
        json!([])
    );
    // Its open invitation went with it.
    let redeem = json!({ "code": code });
    let redeemed = as_user(&app, &b, "POST", "/invitations/redeem", Some(redeem)).await;
    assert_eq!(redeemed.status, StatusCode::NOT_FOUND);

    // Signing in with the old key no longer works.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice.key.sign(&login_message(ORIGIN, &nonce, alice.id));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    let login = call(&app, "POST", "/auth/login", Some(body), true).await;
    assert_eq!(login.status, StatusCode::UNAUTHORIZED);
}

/// The revocation certificate of `identity`, as `POST /auth/revoke` takes it.
fn revocation(identity: &Identity) -> Value {
    let message = revoke_message(identity.id, &identity.keys());
    json!({
        "identityId": identity.id,
        "signingKey": b64(&identity.keys().signing),
        "encryptionKey": b64(&identity.encryption),
        "signature": b64(&identity.key.sign(&message).to_bytes()),
    })
}

#[tokio::test]
async fn revoking_an_identity() {
    let (hub, app) = app();
    let (alice, bob, carol) = (Identity::new(60), Identity::new(61), Identity::new(62));
    let (a, b) = (signed_in(&app, &alice).await, signed_in(&app, &bob).await);
    assert!(hub.befriend(alice.id, bob.id, true));
    let certificate = revocation(&alice);
    let revoke = |body: Value, csrf: bool| {
        let app = app.clone();
        async move {
            call(&app, "POST", "/auth/revoke", Some(body), csrf)
                .await
                .status
        }
    };

    // No session is needed, but the CSRF header is.
    assert_eq!(
        revoke(certificate.clone(), false).await,
        StatusCode::FORBIDDEN
    );
    // Not a certificate.
    let mut short = certificate.clone();
    short["signature"] = json!(b64(&[0; 63]));
    assert_eq!(revoke(short, true).await, StatusCode::BAD_REQUEST);
    let mut extra = certificate.clone();
    extra["reason"] = json!("lost");
    assert_eq!(revoke(extra, true).await, StatusCode::UNPROCESSABLE_ENTITY);
    // Signed by someone else, or for another purpose.
    let mut forged = certificate.clone();
    forged["signature"] = revocation(&bob)["signature"].clone();
    assert_eq!(revoke(forged, true).await, StatusCode::UNAUTHORIZED);
    let mut login = certificate.clone();
    let (_, nonce) = challenge(&app).await;
    let signature = alice.key.sign(&login_message(ORIGIN, &nonce, alice.id));
    login["signature"] = json!(b64(&signature.to_bytes()));
    assert_eq!(revoke(login, true).await, StatusCode::UNAUTHORIZED);
    // A valid certificate of an identity that is not here, and Alice's ID with other keys:
    // one answer, which says nothing about the ID.
    assert_eq!(
        revoke(revocation(&carol), true).await,
        StatusCode::NOT_FOUND
    );
    let imposter = Identity {
        id: alice.id,
        ..Identity::new(63)
    };
    assert_eq!(
        revoke(revocation(&imposter), true).await,
        StatusCode::NOT_FOUND
    );
    assert!(hub.identity_keys(alice.id).is_some());

    // Nothing was revoked so far.
    let ask = json!({ "identityIds": [alice.id, bob.id, carol.id] });
    let asked = as_user(&app, &b, "POST", "/revocations", Some(ask.clone())).await;
    assert_eq!(asked.status, StatusCode::OK);
    assert_eq!(asked.body, json!({ "revoked": [] }));

    assert_eq!(
        revoke(certificate.clone(), true).await,
        StatusCode::NO_CONTENT
    );
    assert_eq!(hub.identity_keys(alice.id), None);
    assert_eq!(
        as_user(&app, &a, "GET", "/auth/session", None).await.status,
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        as_user(&app, &b, "GET", "/friends", None).await.body,
        json!([])
    );
    // Again: the same answer.
    assert_eq!(
        revoke(certificate.clone(), true).await,
        StatusCode::NO_CONTENT
    );

    // The friend's app asks and gets the signature, which it checks against its pin.
    let asked = as_user(&app, &b, "POST", "/revocations", Some(ask.clone())).await;
    assert_eq!(
        asked.body,
        json!({ "revoked": [{ "identityId": alice.id, "signature": certificate["signature"] }] })
    );
    // Only for a signed-in app, with the CSRF header, and not for a list without end.
    let anonymous = call(&app, "POST", "/revocations", Some(ask.clone()), true).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    let forged = call_with(
        &app,
        "POST",
        "/revocations",
        Some(ask),
        false,
        ORIGIN,
        Some(&b),
    )
    .await;
    assert_eq!(forged.status, StatusCode::FORBIDDEN);
    let many: Vec<Uuid> = (0..65).map(|_| Uuid::new_v4()).collect();
    let too_many = json!({ "identityIds": many });
    let refused = as_user(&app, &b, "POST", "/revocations", Some(too_many)).await;
    assert_eq!(refused.status, StatusCode::UNPROCESSABLE_ENTITY);
    let full = json!({ "identityIds": many[..64] });
    let allowed = as_user(&app, &b, "POST", "/revocations", Some(full)).await;
    assert_eq!(allowed.status, StatusCode::OK);

    // Whoever has the keys cannot sign in or register the identity again.
    let (challenge_id, nonce) = challenge(&app).await;
    let signature = alice.key.sign(&login_message(ORIGIN, &nonce, alice.id));
    let body = json!({ "identityId": alice.id, "challengeId": challenge_id, "signature": b64(&signature.to_bytes()) });
    let login = call(&app, "POST", "/auth/login", Some(body), true).await;
    assert_eq!(login.status, StatusCode::UNAUTHORIZED);
    assert_eq!(register(&app, &alice).await.status, StatusCode::GONE);
    assert_eq!(register(&app, &imposter).await.status, StatusCode::GONE);
}

/// A location-key certificate of `identity` as the app uploads it.
fn certificate(identity: &Identity, not_after: i64) -> Value {
    let mut key = LocationKey {
        key_id: Uuid::new_v4(),
        not_after,
        public_key: rand::random(),
        signature: [0; 64],
    };
    key.signature = identity
        .key
        .sign(&certificate_bytes(identity.id, &key))
        .to_bytes();
    json!({
        "keyId": key.key_id,
        "notAfter": key.not_after,
        "publicKey": b64(&key.public_key),
        "signature": b64(&key.signature),
    })
}

fn in_hours(hours: i64) -> i64 {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    i64::try_from(now.as_millis()).unwrap() + hours * 3_600_000
}

#[tokio::test]
async fn location_keys_are_uploaded_and_handed_to_verified_friends() {
    let (hub, app) = app();
    let (alice, bob, carol) = (Identity::new(50), Identity::new(51), Identity::new(52));
    let a = signed_in(&app, &alice).await;
    let b = signed_in(&app, &bob).await;
    let c = signed_in(&app, &carol).await;
    assert!(hub.befriend(alice.id, bob.id, true));
    assert!(hub.befriend(alice.id, carol.id, false));
    let key = certificate(&alice, in_hours(13));
    let put = |session: &'static str, body: Value| {
        let app = app.clone();
        async move { as_user(&app, session, "PUT", "/location-keys", Some(body)).await }
    };
    let (a, b, c): (&'static str, &'static str, &'static str) = (a.leak(), b.leak(), c.leak());

    // Needs a session and the CSRF header.
    let anonymous = call(&app, "PUT", "/location-keys", Some(key.clone()), true).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    let cross_site = call_with(
        &app,
        "PUT",
        "/location-keys",
        Some(key.clone()),
        false,
        ORIGIN,
        Some(a),
    )
    .await;
    assert_eq!(cross_site.status, StatusCode::FORBIDDEN);

    assert_eq!(put(a, key.clone()).await.status, StatusCode::NO_CONTENT);
    // Again, as after every sign-in.
    assert_eq!(put(a, key.clone()).await.status, StatusCode::NO_CONTENT);

    // Bob and Alice verified each other: he gets exactly what she uploaded.
    let friends = as_user(&app, b, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["locationKeys"], json!([key]));
    // Carol and Alice did not.
    let friends = as_user(&app, c, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["locationKeys"], json!([]));
    // Alice has no key of Bob's yet.
    let friends = as_user(&app, a, "GET", "/friends", None).await.body;
    let bob_entry = friends
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["identity"]["identityId"] == json!(bob.id))
        .unwrap();
    assert_eq!(bob_entry["locationKeys"], json!([]));

    // Malformed: a field of the wrong length, or one too many.
    let mut short = certificate(&alice, in_hours(13));
    short["publicKey"] = json!(b64(&[1; 31]));
    assert_eq!(put(a, short).await.status, StatusCode::BAD_REQUEST);
    let mut extra = certificate(&alice, in_hours(13));
    extra["identityId"] = json!(bob.id);
    assert_eq!(put(a, extra).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    // Someone else's certificate, a lifetime that is too long, a key ID used before.
    let foreign = certificate(&bob, in_hours(13));
    assert_eq!(
        put(a, foreign).await.status,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let long = certificate(&bob, in_hours(14));
    assert_eq!(put(b, long).await.status, StatusCode::UNPROCESSABLE_ENTITY);
    let mut reused = certificate(&carol, in_hours(13));
    assert_eq!(put(c, reused.clone()).await.status, StatusCode::NO_CONTENT);
    reused["notAfter"] = json!(in_hours(12));
    assert_eq!(put(c, reused).await.status, StatusCode::CONFLICT);
    // Only so many new ones per identity.
    let mut last = StatusCode::NO_CONTENT;
    for _ in 0..5 {
        last = put(c, certificate(&carol, in_hours(13))).await.status;
    }
    assert_eq!(last, StatusCode::TOO_MANY_REQUESTS);
    let friends = as_user(&app, b, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["locationKeys"], json!([key]));
}

#[test]
fn the_location_key_notice_carries_the_certificate() {
    use event_map_server::protocol::{LocationKeyCertificate, ServerMessage};
    let id = Uuid::new_v4();
    let key_id = Uuid::new_v4();
    let message = ServerMessage::LocationKey {
        identity_id: id,
        certificate: LocationKeyCertificate {
            key_id,
            not_after: 1_798_505_940_000,
            public_key: "cHVibGlj".to_owned(),
            signature: "c2ln".to_owned(),
        },
    };
    assert_eq!(
        serde_json::to_value(&message).unwrap(),
        json!({
            "type": "locationKey",
            "identityId": id,
            "certificate": {
                "keyId": key_id,
                "notAfter": 1_798_505_940_000_i64,
                "publicKey": "cHVibGlj",
                "signature": "c2ln",
            },
        })
    );
}

#[tokio::test]
async fn profiles_are_uploaded_and_handed_to_verified_friends() {
    let (hub, app) = app();
    let (alice, bob, carol) = (Identity::new(60), Identity::new(61), Identity::new(62));
    let a: &'static str = signed_in(&app, &alice).await.leak();
    let b: &'static str = signed_in(&app, &bob).await.leak();
    let c: &'static str = signed_in(&app, &carol).await.leak();
    assert!(hub.befriend(alice.id, bob.id, true));
    assert!(hub.befriend(alice.id, carol.id, false));
    let profile = |version: u64| {
        json!({
            "profileVersion": version,
            "keyId": Uuid::new_v4(),
            "ciphertext": "A".repeat(368),
        })
    };
    let for_bob = profile(1);
    let body = json!({ "profiles": [
        { "recipientId": bob.id, "profile": for_bob },
        { "recipientId": carol.id, "profile": profile(1) },
    ] });

    // Needs a session and the CSRF header.
    let anonymous = call(&app, "PUT", "/profiles", Some(body.clone()), true).await;
    assert_eq!(anonymous.status, StatusCode::UNAUTHORIZED);
    let cross_site = call_with(
        &app,
        "PUT",
        "/profiles",
        Some(body.clone()),
        false,
        ORIGIN,
        Some(a),
    )
    .await;
    assert_eq!(cross_site.status, StatusCode::FORBIDDEN);

    let put = as_user(&app, a, "PUT", "/profiles", Some(body)).await;
    assert_eq!(put.status, StatusCode::NO_CONTENT);

    // Bob and Alice verified each other: he gets exactly what she uploaded for him.
    let friends = as_user(&app, b, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["profile"], for_bob);
    assert_eq!(friends[0]["myProfileVersion"], Value::Null);
    // Carol and Alice did not: nothing was kept for her.
    let friends = as_user(&app, c, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["profile"], Value::Null);
    // Alice sees which version the server holds for whom, and nothing of Bob's yet.
    let friends = as_user(&app, a, "GET", "/friends", None).await.body;
    let entry = |id: Uuid| {
        friends
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["identity"]["identityId"] == json!(id))
            .unwrap()
            .clone()
    };
    assert_eq!(entry(bob.id)["myProfileVersion"], json!(1));
    assert_eq!(entry(bob.id)["profile"], Value::Null);
    assert_eq!(entry(carol.id)["myProfileVersion"], Value::Null);

    // Malformed: a ciphertext of another length, a field too many, no list.
    let mut long = profile(2);
    long["ciphertext"] = json!("A".repeat(369));
    let refused = [
        json!({ "profiles": [{ "recipientId": bob.id, "profile": long }] }),
        json!({ "profiles": [{ "recipientId": bob.id, "profile": profile(2), "name": "Ada" }] }),
        json!({ "profiles": [{ "recipientId": bob.id, "profile": { "name": "Ada" } }] }),
        json!({ "recipientId": bob.id, "profile": profile(2) }),
    ];
    for body in refused {
        let answer = as_user(&app, a, "PUT", "/profiles", Some(body.clone())).await;
        assert_eq!(answer.status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    }
    let friends = as_user(&app, b, "GET", "/friends", None).await.body;
    assert_eq!(friends[0]["profile"], for_bob);
}
