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
    let hub = Arc::new(Hub::new(Config::default()));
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
