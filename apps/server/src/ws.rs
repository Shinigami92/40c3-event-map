//! The WebSocket endpoint (SPEC.md §13).

use std::sync::Arc;

use axum::extract::State;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum_extra::extract::CookieJar;
use futures_util::{SinkExt as _, StreamExt as _};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::hub::Hub;
use crate::protocol::{ClientMessage, RejectCode, ServerMessage};

pub const SESSION_COOKIE: &str = "session";

/// Upgrades an authenticated request from an allowed origin.
pub async fn upgrade(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    ws: WebSocketUpgrade,
) -> Response {
    // Browsers always send Origin on WebSocket handshakes; refusing unknown ones stops
    // other sites from using a visitor's session cookie (cross-site WebSocket hijacking).
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    if !origin.is_some_and(|origin| hub.config().allowed_origins.iter().any(|o| o == origin)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(identity_id) = jar
        .get(SESSION_COOKIE)
        .and_then(|cookie| hub.authenticate(cookie.value()))
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    ws.max_message_size(hub.config().max_message_bytes)
        .on_upgrade(move |socket| run(socket, hub, identity_id))
}

async fn run(socket: WebSocket, hub: Arc<Hub>, identity_id: Uuid) {
    let (tx, mut rx) = mpsc::channel::<ServerMessage>(hub.config().outbox_capacity);
    let Some(session_id) = hub.connect(identity_id, tx) else {
        return;
    };
    tracing::debug!(%session_id, "connected");
    let (mut sink, mut stream) = socket.split();

    // Writer: ends when the hub drops this session's outbox (timeout, slow client).
    let mut writer = tokio::spawn(async move {
        while let Some(message) = rx.recv().await {
            let Ok(text) = serde_json::to_string(&message) else {
                continue;
            };
            if sink.send(Message::Text(text.into())).await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });

    let reader = {
        let hub = Arc::clone(&hub);
        async move {
            while let Some(Ok(frame)) = stream.next().await {
                let text = match frame {
                    Message::Text(text) => Some(text),
                    Message::Binary(_) => None,
                    Message::Close(_) => break,
                    // Pings are answered by the WebSocket layer.
                    Message::Ping(_) | Message::Pong(_) => continue,
                };
                if !hub.admit(identity_id, session_id) {
                    reply(&hub, identity_id, session_id, RejectCode::RateLimited);
                    continue;
                }
                // Binary frames are not part of the protocol.
                let Some(text) = text else {
                    reply(&hub, identity_id, session_id, RejectCode::InvalidMessage);
                    continue;
                };
                match serde_json::from_str::<ClientMessage>(&text) {
                    Ok(message) => {
                        for rejection in hub.handle(identity_id, session_id, message) {
                            hub.send_to_session(identity_id, session_id, rejection);
                        }
                    }
                    // Never log the message: it may contain location ciphertext.
                    Err(_) => reply(&hub, identity_id, session_id, RejectCode::InvalidMessage),
                }
            }
        }
    };

    tokio::select! {
        _ = &mut writer => {},
        () = reader => writer.abort(),
    }
    hub.disconnect(identity_id, session_id);
    tracing::debug!(%session_id, "disconnected");
}

fn reply(hub: &Hub, identity_id: Uuid, session_id: Uuid, code: RejectCode) {
    hub.send_to_session(
        identity_id,
        session_id,
        ServerMessage::Rejected {
            code,
            sequence: None,
        },
    );
}
