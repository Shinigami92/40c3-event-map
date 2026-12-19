use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use event_map_server::store::{self, Store};
use event_map_server::{Config, Hub};
use tracing_subscriber::EnvFilter;

/// How long open WebSockets get to close on shutdown.
const DRAIN_TIMEOUT: Duration = Duration::from_secs(5);
/// How often the status line is logged.
const STATUS_INTERVAL: Duration = Duration::from_secs(60);

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let filter = EnvFilter::try_from_default_env().unwrap_or_else(|_| "info,sqlx=warn".into());
    // `LOG_FORMAT=json`: one JSON object per line, for log collectors (SPEC.md §19).
    if std::env::var("LOG_FORMAT").as_deref() == Ok("json") {
        tracing_subscriber::fmt()
            .json()
            .with_current_span(false)
            .with_env_filter(filter)
            .init();
    } else {
        tracing_subscriber::fmt().with_env_filter(filter).init();
    }

    let addr: SocketAddr = std::env::var("BIND_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:8080".to_owned())
        .parse()?;
    match std::env::args().nth(1).as_deref() {
        Some("delete-all-data") => return delete_all_data().await,
        Some("healthcheck") => healthcheck(addr).await,
        Some(other) => {
            eprintln!("unknown command {other}; commands: healthcheck, delete-all-data");
            std::process::exit(2);
        }
        None => {}
    }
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
    if config.invitations_closed {
        tracing::info!("invitations are closed: no new friendships");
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
    let reporter = tokio::spawn(status_loop(Arc::clone(&hub)));
    let listener = tokio::net::TcpListener::bind(addr).await?;
    tracing::info!(%addr, "listening");

    let database = store.as_ref().map(|(store, _, _)| store.pool().clone());
    let router = event_map_server::router_with_database(Arc::clone(&hub), database);
    // On SIGTERM the listener closes and HTTP requests in progress finish.
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .with_graceful_shutdown(shutdown_signal())
    .await?;
    // WebSockets outlive that: close them, so clients see a clean close and reconnect with
    // backoff (to the next server, SPEC.md §13), instead of waiting for a timeout.
    let closed = hub.close_all_connections();
    let drained = tokio::time::timeout(DRAIN_TIMEOUT, async {
        while hub.open_connections() > 0 {
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await;
    tracing::info!(
        closed,
        left = hub.open_connections(),
        complete = drained.is_ok(),
        "closed WebSocket connections"
    );
    sweeper.abort();
    reporter.abort();
    if let Some((store, writer, ownership)) = store {
        store::flush_before_exit(&hub, &store, writer, Duration::from_secs(10)).await;
        drop(ownership);
    }
    Ok(())
}

/// `event-map-server delete-all-data --yes`: deletes every identity, friendship, tombstone
/// and revocation, for the end of the event (SPEC.md §15, "Event shutdown"). Refuses while a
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

/// Logs totals once a minute (SPEC.md §19, "Operational diagnostics"): counts only.
async fn status_loop(hub: Arc<Hub>) {
    let start = tokio::time::Instant::now() + STATUS_INTERVAL;
    let mut interval = tokio::time::interval_at(start, STATUS_INTERVAL);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    loop {
        interval.tick().await;
        let status = hub.status();
        tracing::info!(
            connections = status.connections,
            online = status.online,
            identities = status.identities,
            friendships = status.friendships,
            held_positions = status.held_positions,
            location_keys = status.location_keys,
            profiles = status.profiles,
            open_invitations = status.open_invitations,
            revoked = status.revoked,
            pending_writes = status.pending_writes,
            "status"
        );
    }
}

/// `event-map-server healthcheck`: asks the server on `BIND_ADDR` whether it is ready and
/// exits with 0 if so. For container health checks: the image has no shell, curl or wget.
async fn healthcheck(addr: SocketAddr) -> ! {
    use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};

    let target = if addr.ip().is_unspecified() {
        SocketAddr::new(std::net::Ipv4Addr::LOCALHOST.into(), addr.port())
    } else {
        addr
    };
    let check = async {
        let mut stream = tokio::net::TcpStream::connect(target).await?;
        stream
            .write_all(b"GET /ready HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await?;
        let mut response = Vec::new();
        stream.read_to_end(&mut response).await?;
        Ok::<_, std::io::Error>(response.starts_with(b"HTTP/1.1 200 "))
    };
    let ready = matches!(
        tokio::time::timeout(Duration::from_secs(5), check).await,
        Ok(Ok(true))
    );
    if !ready {
        eprintln!("not ready");
    }
    std::process::exit(if ready { 0 } else { 1 });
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
