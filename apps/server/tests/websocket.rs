//! End-to-end: real TCP, real WebSocket handshake, two clients.

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use event_map_server::{Config, Hub, SESSION_COOKIE};
use futures_util::{SinkExt as _, StreamExt as _};
use serde_json::{Value, json};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
use tokio_tungstenite::tungstenite::{Error, Message};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async};

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

const ORIGIN: &str = "http://localhost:3040";

async fn start() -> (Arc<Hub>, String) {
    start_with(Config::default()).await
}

async fn start_with(config: Config) -> (Arc<Hub>, String) {
    let hub = Arc::new(Hub::new(config));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("ws://{}/ws", listener.local_addr().unwrap());
    let app = event_map_server::router(Arc::clone(&hub));
    tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    (hub, url)
}

async fn open(url: &str, origin: Option<&str>, token: Option<&str>) -> Result<Socket, Error> {
    let mut request = url.into_client_request().unwrap();
    if let Some(origin) = origin {
        request
            .headers_mut()
            .insert("origin", origin.parse().unwrap());
    }
    if let Some(token) = token {
        let cookie = format!("{SESSION_COOKIE}={token}");
        request
            .headers_mut()
            .insert("cookie", cookie.parse().unwrap());
    }
    connect_async(request).await.map(|(socket, _)| socket)
}

async fn next(socket: &mut Socket) -> Value {
    let frame = tokio::time::timeout(Duration::from_secs(2), socket.next())
        .await
        .expect("message within 2 s")
        .expect("open")
        .expect("frame");
    serde_json::from_str(frame.to_text().unwrap()).unwrap()
}

/// Reads until a message of this type arrives.
async fn next_of(socket: &mut Socket, kind: &str) -> Value {
    loop {
        let message = next(socket).await;
        if message["type"] == kind {
            return message;
        }
    }
}

/// Whether the server closes the connection within 2 s (messages before that are skipped).
async fn closed(socket: &mut Socket) -> bool {
    let wait = async {
        loop {
            match socket.next().await {
                None | Some(Err(_) | Ok(Message::Close(_))) => return,
                Some(Ok(_)) => {}
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(2), wait)
        .await
        .is_ok()
}

/// The connection still answers: garbage gets a rejection.
async fn answers(socket: &mut Socket) -> bool {
    socket
        .send(Message::Text("{\"type\":\"teleport\"}".into()))
        .await
        .is_ok()
        && next_of(socket, "rejected").await["code"] == "invalidMessage"
}

fn status(result: Result<Socket, Error>) -> u16 {
    match result {
        Err(Error::Http(response)) => response.status().as_u16(),
        other => panic!("expected HTTP error, got {:?}", other.map(|_| ())),
    }
}

#[tokio::test]
async fn handshake_requires_allowed_origin_and_session() {
    let (hub, url) = start().await;
    let token = hub.issue_session(hub.create_identity()).unwrap();
    assert_eq!(status(open(&url, None, Some(&token)).await), 403);
    assert_eq!(
        status(open(&url, Some("https://evil.example"), Some(&token)).await),
        403
    );
    assert_eq!(status(open(&url, Some(ORIGIN), None).await), 401);
    assert_eq!(status(open(&url, Some(ORIGIN), Some("forged")).await), 401);
    assert!(open(&url, Some(ORIGIN), Some(&token)).await.is_ok());
}

#[tokio::test]
async fn relays_encrypted_location_between_friends() {
    let (hub, url) = start().await;
    let (a, b) = (hub.create_identity(), hub.create_identity());
    hub.befriend(a, b, true);
    let alice_token = hub.issue_session(a).unwrap();
    let bob_token = hub.issue_session(b).unwrap();

    let mut alice = open(&url, Some(ORIGIN), Some(&alice_token)).await.unwrap();
    let welcome = next(&mut alice).await;
    assert_eq!(welcome["type"], "welcome");
    assert_eq!(welcome["identityId"], a.to_string());
    let session_id = welcome["sessionId"].as_str().unwrap().to_owned();

    let mut bob = open(&url, Some(ORIGIN), Some(&bob_token)).await.unwrap();
    assert_eq!(
        next_of(&mut bob, "presence").await,
        json!({ "type": "presence", "identityId": a.to_string(), "online": true })
    );

    let now = i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap();
    let envelope = json!({
        "protocolVersion": 1,
        "senderId": a,
        "recipientId": b,
        "sessionId": session_id,
        "sequence": 1,
        "timestamp": now,
        "retainUntil": now + 3_600_000,
        "ciphertext": "c2VjcmV0",
        "signature": "c2ln",
    });
    let message = json!({ "type": "location", "envelopes": [envelope] });
    alice
        .send(Message::Text(message.to_string().into()))
        .await
        .unwrap();
    assert_eq!(
        next_of(&mut bob, "location").await,
        json!({ "type": "location", "envelope": envelope, "held": false })
    );

    // Garbage is answered, never echoed or logged.
    alice
        .send(Message::Text("{\"type\":\"teleport\"}".into()))
        .await
        .unwrap();
    assert_eq!(
        next_of(&mut alice, "rejected").await,
        json!({ "type": "rejected", "code": "invalidMessage", "sequence": null })
    );

    // Bob reconnects and gets the held position.
    bob.close(None).await.unwrap();
    let mut bob = open(&url, Some(ORIGIN), Some(&bob_token)).await.unwrap();
    assert_eq!(
        next_of(&mut bob, "location").await,
        json!({ "type": "location", "envelope": envelope, "held": true })
    );
}

#[tokio::test]
async fn token_in_url_only_with_dev_auth() {
    let (hub, url) = start().await;
    let token = hub.issue_session(hub.create_identity()).unwrap();
    let result = open(&format!("{url}?token={token}"), Some(ORIGIN), None).await;
    if cfg!(feature = "dev-auth") {
        assert!(result.is_ok());
    } else {
        assert_eq!(status(result), 401);
    }
}

/// The simulator's attendees share one browser cookie; each must still be itself.
#[cfg(feature = "dev-auth")]
#[tokio::test]
async fn url_token_wins_over_cookie_with_dev_auth() {
    let (hub, url) = start().await;
    let (cookie_id, url_id) = (hub.create_identity(), hub.create_identity());
    let cookie_token = hub.issue_session(cookie_id).unwrap();
    let url_token = hub.issue_session(url_id).unwrap();
    let mut socket = open(
        &format!("{url}?token={url_token}"),
        Some(ORIGIN),
        Some(&cookie_token),
    )
    .await
    .unwrap();
    assert_eq!(next(&mut socket).await["identityId"], url_id.to_string());
}

#[tokio::test]
async fn client_close_gets_a_close_frame() {
    let (hub, url) = start().await;
    let token = hub.issue_session(hub.create_identity()).unwrap();
    let mut socket = open(&url, Some(ORIGIN), Some(&token)).await.unwrap();
    assert_eq!(next(&mut socket).await["type"], "welcome");
    socket.close(None).await.unwrap();
    // The handshake completes instead of the connection being dropped.
    loop {
        match tokio::time::timeout(Duration::from_secs(2), socket.next()).await {
            Ok(Some(Ok(_))) => continue,
            Ok(None) => break,
            Ok(Some(Err(error))) => panic!("{error}"),
            Err(_) => panic!("no close within 2 s"),
        }
    }
}

#[tokio::test]
async fn signing_out_closes_the_connections_of_that_session_only() {
    let (hub, url) = start().await;
    let id = hub.create_identity();
    let phone = hub.issue_session(id).unwrap();
    let laptop = hub.issue_session(id).unwrap();
    let mut on_phone = open(&url, Some(ORIGIN), Some(&phone)).await.unwrap();
    let mut on_laptop = open(&url, Some(ORIGIN), Some(&laptop)).await.unwrap();
    next_of(&mut on_phone, "welcome").await;
    next_of(&mut on_laptop, "welcome").await;

    // What `POST /auth/logout` does with the phone's cookie.
    hub.revoke_session(&phone);
    assert!(closed(&mut on_phone).await);
    assert!(answers(&mut on_laptop).await);
    // And the phone cannot come back with the old cookie.
    assert_eq!(status(open(&url, Some(ORIGIN), Some(&phone)).await), 401);
}

#[tokio::test]
async fn an_expired_session_closes_its_connection() {
    let (hub, url) = start_with(Config {
        session_lifetime: Duration::from_millis(300),
        ..Config::default()
    })
    .await;
    let token = hub.issue_session(hub.create_identity()).unwrap();
    let mut socket = open(&url, Some(ORIGIN), Some(&token)).await.unwrap();
    next_of(&mut socket, "welcome").await;
    hub.sweep();
    assert!(answers(&mut socket).await);
    tokio::time::sleep(Duration::from_millis(400)).await;
    hub.sweep();
    assert!(closed(&mut socket).await);
}

#[tokio::test]
async fn an_open_connection_keeps_its_session_from_idling_out() {
    let (hub, url) = start_with(Config {
        session_idle_timeout: Duration::from_millis(300),
        ..Config::default()
    })
    .await;
    let token = hub.issue_session(hub.create_identity()).unwrap();
    let mut socket = open(&url, Some(ORIGIN), Some(&token)).await.unwrap();
    next_of(&mut socket, "welcome").await;
    let heartbeat = json!({ "type": "heartbeat" }).to_string();
    for _ in 0..6 {
        tokio::time::sleep(Duration::from_millis(100)).await;
        socket
            .send(Message::Text(heartbeat.clone().into()))
            .await
            .unwrap();
    }
    hub.sweep();
    assert!(answers(&mut socket).await);
    // Silence: the session idles out, and the connection with it.
    tokio::time::sleep(Duration::from_millis(400)).await;
    hub.sweep();
    assert!(closed(&mut socket).await);
}
