//! The WebSocket endpoint (SPEC.md §13).

use std::sync::Arc;

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{RawQuery, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum_extra::extract::CookieJar;
use futures_util::stream::SplitStream;
use futures_util::{SinkExt as _, StreamExt as _};
use tokio::sync::mpsc;
use uuid::Uuid;

use crate::hub::{Handshake, Hub, SessionKey};
use crate::protocol::{ClientMessage, RejectCode, ServerMessage};

/// The `__Host-` prefix makes browsers insist on `Secure`, `Path=/` and no `Domain`, so no
/// other host (or subdomain) can set or overwrite it.
pub const SESSION_COOKIE: &str = "__Host-session";
/// How long a closing connection may take to send what is left.
const CLOSE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(1);

/// Upgrades an authenticated request from an allowed origin.
pub async fn upgrade(
    State(hub): State<Arc<Hub>>,
    headers: HeaderMap,
    jar: CookieJar,
    RawQuery(query): RawQuery,
    ws: WebSocketUpgrade,
) -> Response {
    #[cfg(not(feature = "dev-auth"))]
    let _ = query;
    // Browsers always send Origin on WebSocket handshakes; refusing unknown ones stops
    // other sites from using a visitor's session cookie (cross-site WebSocket hijacking).
    let origin = headers
        .get(header::ORIGIN)
        .and_then(|value| value.to_str().ok());
    if !origin.is_some_and(|origin| hub.config().allowed_origins.iter().any(|o| o == origin)) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let token = jar
        .get(SESSION_COOKIE)
        .map(|cookie| cookie.value().to_owned());
    // Development only: the simulator's synthetic attendees share one browser (and its
    // cookie), so each passes its own token in the URL, which takes precedence. Never
    // compiled into a normal build.
    #[cfg(feature = "dev-auth")]
    let token = dev_token(query.as_deref()).or(token);
    let Some((identity_id, auth)) = token.and_then(|token| hub.authenticate_session(&token)) else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    // Before the slot, so that sockets which never say `hello` cannot take every slot.
    let Some(handshake) = hub.handshake(identity_id) else {
        return StatusCode::TOO_MANY_REQUESTS.into_response();
    };
    // Held until the connection ends. The client retries later, like after a network loss.
    let Some(slot) = hub.connection_slot() else {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    };
    ws.max_message_size(hub.config().max_message_bytes)
        .on_upgrade(move |socket| async move {
            run(socket, hub, identity_id, auth, handshake).await;
            drop(slot);
        })
}

#[cfg(feature = "dev-auth")]
fn dev_token(query: Option<&str>) -> Option<String> {
    query?
        .split('&')
        .find_map(|pair| pair.strip_prefix("token="))
        .map(str::to_owned)
}

/// Waits for the client's `hello` and returns the app session it announces.
async fn hello(stream: &mut SplitStream<WebSocket>) -> Option<Uuid> {
    loop {
        match stream.next().await? {
            Ok(Message::Ping(_) | Message::Pong(_)) => {}
            Ok(Message::Text(text)) => {
                return match serde_json::from_str::<ClientMessage>(&text) {
                    Ok(ClientMessage::Hello { session_id }) => Some(session_id),
                    _ => None,
                };
            }
            _ => return None,
        }
    }
}

async fn run(
    socket: WebSocket,
    hub: Arc<Hub>,
    identity_id: Uuid,
    auth: SessionKey,
    handshake: Handshake,
) {
    let (mut sink, mut stream) = socket.split();
    let announced = tokio::time::timeout(hub.config().hello_timeout, hello(&mut stream)).await;
    drop(handshake);
    let Ok(Some(session_id)) = announced else {
        // Not speaking the protocol: close without registering anything.
        let _ = sink.close().await;
        return;
    };
    let (tx, mut rx) = mpsc::channel::<ServerMessage>(hub.config().outbox_capacity);
    let Some(connection) = hub.connect(identity_id, session_id, Some(auth), tx) else {
        let _ = sink.close().await;
        return;
    };
    // The connection ID only, never the app session (it would link reconnects in the log).
    tracing::debug!(%connection, "connected");

    // Writer: ends when the hub drops this session's outbox (timeout, slow client, or the
    // sign-in session ended).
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
                if !hub.admit(identity_id, connection) {
                    reply(&hub, identity_id, connection, RejectCode::RateLimited);
                    continue;
                }
                // Binary frames are not part of the protocol.
                let Some(text) = text else {
                    reply(&hub, identity_id, connection, RejectCode::InvalidMessage);
                    continue;
                };
                match serde_json::from_str::<ClientMessage>(&text) {
                    Ok(message) => {
                        for rejection in hub.handle(identity_id, connection, message) {
                            hub.send_to_session(identity_id, connection, rejection);
                        }
                    }
                    // Never log the message: it may contain location ciphertext.
                    Err(_) => reply(&hub, identity_id, connection, RejectCode::InvalidMessage),
                }
            }
        }
    };

    let writer_done = tokio::select! {
        _ = &mut writer => true,
        () = reader => false,
    };
    // Dropping the session drops its outbox, so the writer sends the close frame and ends.
    hub.disconnect(identity_id, connection);
    if !writer_done
        && tokio::time::timeout(CLOSE_TIMEOUT, &mut writer)
            .await
            .is_err()
    {
        writer.abort();
    }
    tracing::debug!(%connection, "disconnected");
}

fn reply(hub: &Hub, identity_id: Uuid, connection: Uuid, code: RejectCode) {
    hub.send_to_session(
        identity_id,
        connection,
        ServerMessage::Rejected {
            code,
            sequence: None,
        },
    );
}
