use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use event_map_server::store::{self, Store};
use event_map_server::{Config, Hub};
use tracing_subscriber::EnvFilter;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,sqlx=warn".into()),
        )
        .init();

    let addr: SocketAddr = std::env::var("BIND_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:8080".to_owned())
        .parse()?;
    let config = Config::from_env();
    tracing::info!(origins = ?config.allowed_origins, "allowed WebSocket origins");
    #[cfg(feature = "dev-auth")]
    tracing::warn!("dev-auth is enabled: anyone can create identities. Never deploy this build.");

    // With a database, identities and friendships survive restarts (SPEC.md §14).
    let (hub, store) = match std::env::var("DATABASE_URL") {
        Ok(url) if !url.is_empty() => {
            let store = Store::connect(&url).await?;
            if std::env::var("RUN_MIGRATIONS").as_deref() != Ok("false") {
                store.migrate().await?;
            }
            let snapshot = store.load().await?;
            tracing::info!(
                identities = snapshot.identities.len(),
                friendships = snapshot.friendships.len(),
                "loaded from the database"
            );
            let (hub, notify) = Hub::with_snapshot(config, snapshot);
            let hub = Arc::new(hub);
            let writer = tokio::spawn(store::persist_loop(Arc::clone(&hub), store.clone(), notify));
            (hub, Some((store, writer)))
        }
        _ => {
            tracing::warn!("no DATABASE_URL: identities and friendships are lost on restart");
            (Arc::new(Hub::new(config)), None)
        }
    };
    let sweeper = tokio::spawn(event_map_server::sweep_loop(Arc::clone(&hub)));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(%addr, "listening");

    axum::serve(listener, event_map_server::router(Arc::clone(&hub)))
        .with_graceful_shutdown(shutdown_signal())
        .await?;
    sweeper.abort();
    if let Some((store, writer)) = store {
        store::flush_before_exit(&hub, &store, writer, Duration::from_secs(10)).await;
    }
    Ok(())
}

async fn shutdown_signal() {
    let ctrl_c = async {
        tokio::signal::ctrl_c()
            .await
            .expect("install Ctrl+C handler");
    };
    #[cfg(unix)]
    let terminate = async {
        tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("install SIGTERM handler")
            .recv()
            .await;
    };
    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        () = ctrl_c => {},
        () = terminate => {},
    }
    tracing::info!("shutting down");
}
