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

    if std::env::args().nth(1).as_deref() == Some("delete-all-data") {
        return delete_all_data().await;
    }

    let addr: SocketAddr = std::env::var("BIND_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:8080".to_owned())
        .parse()?;
    let config = Config::from_env()?;
    tracing::info!(origins = ?config.allowed_origins, "allowed WebSocket origins");
    match &config.client_address_header {
        Some(header) => tracing::info!(header, "client addresses from the reverse proxy"),
        None => tracing::info!("client addresses from the connection (no reverse proxy header)"),
    }
    match config.delete_inactive_after_days {
        Some(days) => tracing::info!(days, "identities unused this long are deleted"),
        None => tracing::info!("unused identities are kept"),
    }
    #[cfg(feature = "dev-auth")]
    tracing::warn!("dev-auth is enabled: anyone can create identities. Never deploy this build.");

    // With a database, identities and friendships survive restarts (SPEC.md §14).
    let (hub, store) = match std::env::var("DATABASE_URL") {
        Ok(url) if !url.is_empty() => {
            let store = Store::connect(&url).await?;
            let ownership = store.claim().await?;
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
            (hub, Some((store, writer, ownership)))
        }
        _ => {
            tracing::warn!("no DATABASE_URL: identities and friendships are lost on restart");
            (Arc::new(Hub::new(config)), None)
        }
    };
    let sweeper = tokio::spawn(event_map_server::sweep_loop(Arc::clone(&hub)));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(%addr, "listening");

    let router = event_map_server::router(Arc::clone(&hub));
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    sweeper.abort();
    if let Some((store, writer, ownership)) = store {
        store::flush_before_exit(&hub, &store, writer, Duration::from_secs(10)).await;
        drop(ownership);
    }
    Ok(())
}

/// `event-map-server delete-all-data --yes`: deletes every identity, friendship and
/// tombstone, for the end of the event (SPEC.md §15, "Event shutdown"). Refuses while a
/// server runs on the database, which would otherwise write its memory back.
async fn delete_all_data() -> Result<(), Box<dyn std::error::Error>> {
    let url = std::env::var("DATABASE_URL").map_err(|_| "DATABASE_URL is not set")?;
    if std::env::args().nth(2).as_deref() != Some("--yes") {
        eprintln!(
            "This deletes every identity and friendship in the database for good.\n\
             Stop the server first, then run: event-map-server delete-all-data --yes"
        );
        std::process::exit(2);
    }
    let store = Store::connect(&url).await?;
    let _ownership = store.claim().await?;
    let (identities, friendships) = store.delete_all().await?;
    println!("Deleted {identities} identities and {friendships} friendships.");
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
