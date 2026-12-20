//! PostgreSQL persistence for identities, friendships and location-key certificates
//! (SPEC.md §14).
//!
//! Memory stays authoritative while the server runs, so a revocation takes effect at once
//! even when the database is slow or down. Every change marks its record dirty in the hub;
//! one writer copies the current state of dirty records, in one transaction per batch,
//! retries after a failure and flushes on shutdown. A crash can lose the last moments of
//! changes; it never stores more than the hub had.

use std::sync::Arc;
use std::time::Duration;

use sqlx::pool::PoolConnection;
use sqlx::postgres::{PgPool, PgPoolOptions, PgRow};
use sqlx::{Postgres, Row, Transaction};
use tokio::sync::{Mutex, Notify};
use tokio::task::JoinHandle;

use crate::hub::{
    FriendshipRecord, Hub, IdentityKeys, IdentityRecord, LocationKey, Permissions, Record,
    Revocation, Snapshot, Tombstone,
};
use crate::protocol::LocationPrecision;

pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Session-level advisory lock held by whoever owns the data: the running server, or the
/// command deleting it. Memory is authoritative, so two servers on the same tables would
/// overwrite each other's changes. Keyed by this constant and the schema, as the tables
/// are.
const OWNER_LOCK: i32 = 0x6576_6d61; // "evma"

/// Holds the owner lock until dropped (the connection closes, PostgreSQL releases it).
pub struct Ownership {
    _connection: PoolConnection<Postgres>,
}

pub enum ClaimError {
    /// Another server or command holds the lock.
    InUse,
    Database(sqlx::Error),
}

impl std::fmt::Display for ClaimError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::InUse => write!(
                f,
                "another event-map-server (or delete-all-data) is using this database"
            ),
            Self::Database(error) => write!(f, "{error}"),
        }
    }
}

// `main` prints errors with Debug: show the sentence, not the variant.
impl std::fmt::Debug for ClaimError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        std::fmt::Display::fmt(self, f)
    }
}

impl std::error::Error for ClaimError {}

#[derive(Clone)]
pub struct Store {
    pool: PgPool,
    /// Held from taking dirty records until they are written, so batches never overtake
    /// each other and shutdown can wait for a write in progress.
    writing: Arc<Mutex<()>>,
}

fn precision_text(precision: LocationPrecision) -> &'static str {
    match precision {
        LocationPrecision::Precise => "precise",
        LocationPrecision::Approximate => "approximate",
    }
}

fn precision_from(text: &str) -> LocationPrecision {
    if text == "approximate" {
        LocationPrecision::Approximate
    } else {
        LocationPrecision::Precise
    }
}

fn bytes<const N: usize>(row: &PgRow, column: &str) -> Result<[u8; N], sqlx::Error> {
    let bytes: Vec<u8> = row.try_get(column)?;
    bytes.try_into().map_err(|_| sqlx::Error::ColumnDecode {
        index: column.to_owned(),
        source: format!("expected {N} bytes").into(),
    })
}

fn key(row: &PgRow, column: &str) -> Result<[u8; 32], sqlx::Error> {
    bytes(row, column)
}

fn permissions(row: &PgRow, side: &str) -> Result<Permissions, sqlx::Error> {
    let precision: String = row.try_get(format!("{side}_precision").as_str())?;
    Ok(Permissions {
        share_my_location: row.try_get(format!("{side}_shares").as_str())?,
        allow_viewing_their_location: row.try_get(format!("{side}_views").as_str())?,
        share_only_while_active: row.try_get(format!("{side}_only_while_active").as_str())?,
        location_precision: precision_from(&precision),
    })
}

impl Store {
    pub async fn connect(url: &str) -> Result<Self, sqlx::Error> {
        let pool = PgPoolOptions::new()
            .max_connections(4)
            .acquire_timeout(Duration::from_secs(5))
            .connect(url)
            .await?;
        Ok(Self::from_pool(pool))
    }

    pub fn from_pool(pool: PgPool) -> Self {
        Self {
            pool,
            writing: Arc::new(Mutex::new(())),
        }
    }

    pub fn pool(&self) -> &PgPool {
        &self.pool
    }

    /// Takes the owner lock, or fails at once if someone else holds it.
    pub async fn claim(&self) -> Result<Ownership, ClaimError> {
        let mut connection = self.pool.acquire().await.map_err(ClaimError::Database)?;
        let acquired: bool =
            sqlx::query_scalar("SELECT pg_try_advisory_lock($1, hashtext(current_schema()))")
                .bind(OWNER_LOCK)
                .fetch_one(&mut *connection)
                .await
                .map_err(ClaimError::Database)?;
        if acquired {
            // Never back into the pool: closing the connection is what releases the lock.
            connection.close_on_drop();
            Ok(Ownership {
                _connection: connection,
            })
        } else {
            Err(ClaimError::InUse)
        }
    }

    /// Deletes every identity and friendship (SPEC.md §15, "Event shutdown"); the location
    /// keys go with their identities. Returns the numbers of identities and friendships
    /// deleted. The caller must hold the owner lock.
    pub async fn delete_all(&self) -> Result<(u64, u64), sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        let friendships = sqlx::query("DELETE FROM friendships")
            .execute(&mut *tx)
            .await?
            .rows_affected();
        let identities = sqlx::query("DELETE FROM identities")
            .execute(&mut *tx)
            .await?
            .rows_affected();
        sqlx::query("DELETE FROM deleted_identities")
            .execute(&mut *tx)
            .await?;
        sqlx::query("DELETE FROM revoked_identities")
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok((identities, friendships))
    }

    pub async fn migrate(&self) -> Result<(), sqlx::migrate::MigrateError> {
        MIGRATOR.run(&self.pool).await
    }

    pub async fn load(&self) -> Result<Snapshot, sqlx::Error> {
        // Days as integers (date - date), so no date library is needed.
        let identities = sqlx::query(
            "SELECT id, signing_key, encryption_key, sharing,
                 last_active_on - DATE '1970-01-01' AS active_on
             FROM identities",
        )
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|row| {
            Ok(IdentityRecord {
                id: row.try_get("id")?,
                keys: IdentityKeys {
                    signing: key(row, "signing_key")?,
                    encryption: key(row, "encryption_key")?,
                },
                sharing: row.try_get("sharing")?,
                active_on: row.try_get("active_on")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
        let friendships = sqlx::query("SELECT * FROM friendships")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|row| {
                Ok(FriendshipRecord {
                    a: row.try_get("identity_a")?,
                    b: row.try_get("identity_b")?,
                    a_verified_b: row.try_get("a_verified_b")?,
                    b_verified_a: row.try_get("b_verified_a")?,
                    a_permissions: permissions(row, "a")?,
                    b_permissions: permissions(row, "b")?,
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        let tombstones = sqlx::query("SELECT id_hash, key_hash FROM deleted_identities")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|row| {
                Ok(Tombstone {
                    id_hash: key(row, "id_hash")?,
                    key_hash: key(row, "key_hash")?,
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        let location_keys = sqlx::query(
            "SELECT identity_id, key_id, not_after, public_key, signature FROM location_keys",
        )
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|row| {
            Ok((
                row.try_get("identity_id")?,
                LocationKey {
                    key_id: row.try_get("key_id")?,
                    not_after: row.try_get("not_after")?,
                    public_key: bytes(row, "public_key")?,
                    signature: bytes(row, "signature")?,
                },
            ))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
        let revocations = sqlx::query("SELECT id_hash, signature FROM revoked_identities")
            .fetch_all(&self.pool)
            .await?
            .iter()
            .map(|row| {
                Ok(Revocation {
                    id_hash: key(row, "id_hash")?,
                    signature: bytes(row, "signature")?,
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        Ok(Snapshot {
            identities,
            friendships,
            tombstones,
            location_keys,
            revocations,
        })
    }

    /// Writes the records in one transaction: all or nothing.
    pub async fn write(&self, records: &[Record]) -> Result<(), sqlx::Error> {
        let mut tx = self.pool.begin().await?;
        for record in records {
            write_record(&mut tx, record).await?;
        }
        tx.commit().await
    }
}

async fn write_record(
    tx: &mut Transaction<'_, Postgres>,
    record: &Record,
) -> Result<(), sqlx::Error> {
    match record {
        Record::Identity(identity) => {
            // Keys never change for an ID; the sharing switch and the last day do.
            sqlx::query(
                "INSERT INTO identities (id, signing_key, encryption_key, sharing, last_active_on)
                 VALUES ($1, $2, $3, $4, DATE '1970-01-01' + $5::integer)
                 ON CONFLICT (id) DO UPDATE SET
                     sharing = EXCLUDED.sharing, last_active_on = EXCLUDED.last_active_on",
            )
            .bind(identity.id)
            .bind(identity.keys.signing.as_slice())
            .bind(identity.keys.encryption.as_slice())
            .bind(identity.sharing)
            .bind(identity.active_on)
            .execute(&mut **tx)
            .await?;
        }
        Record::Friendship(f) => {
            let (pa, pb) = (&f.a_permissions, &f.b_permissions);
            sqlx::query(
                "INSERT INTO friendships (identity_a, identity_b, a_verified_b, b_verified_a,
                     a_shares, a_views, a_only_while_active, a_precision,
                     b_shares, b_views, b_only_while_active, b_precision)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
                 ON CONFLICT (identity_a, identity_b) DO UPDATE SET
                     a_verified_b = EXCLUDED.a_verified_b, b_verified_a = EXCLUDED.b_verified_a,
                     a_shares = EXCLUDED.a_shares, a_views = EXCLUDED.a_views,
                     a_only_while_active = EXCLUDED.a_only_while_active,
                     a_precision = EXCLUDED.a_precision,
                     b_shares = EXCLUDED.b_shares, b_views = EXCLUDED.b_views,
                     b_only_while_active = EXCLUDED.b_only_while_active,
                     b_precision = EXCLUDED.b_precision,
                     updated_at = now()",
            )
            .bind(f.a)
            .bind(f.b)
            .bind(f.a_verified_b)
            .bind(f.b_verified_a)
            .bind(pa.share_my_location)
            .bind(pa.allow_viewing_their_location)
            .bind(pa.share_only_while_active)
            .bind(precision_text(pa.location_precision))
            .bind(pb.share_my_location)
            .bind(pb.allow_viewing_their_location)
            .bind(pb.share_only_while_active)
            .bind(precision_text(pb.location_precision))
            .execute(&mut **tx)
            .await?;
        }
        Record::LocationKey(identity, location_key) => {
            // A certificate never changes.
            sqlx::query(
                "INSERT INTO location_keys (identity_id, key_id, not_after, public_key, signature)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (identity_id, key_id) DO NOTHING",
            )
            .bind(identity)
            .bind(location_key.key_id)
            .bind(location_key.not_after)
            .bind(location_key.public_key.as_slice())
            .bind(location_key.signature.as_slice())
            .execute(&mut **tx)
            .await?;
        }
        Record::NoLocationKey(identity, key_id) => {
            sqlx::query("DELETE FROM location_keys WHERE identity_id = $1 AND key_id = $2")
                .bind(identity)
                .bind(key_id)
                .execute(&mut **tx)
                .await?;
        }
        Record::NoIdentity(id, tombstone) => {
            // Its friendships and location keys are deleted with it (ON DELETE CASCADE).
            sqlx::query("DELETE FROM identities WHERE id = $1")
                .bind(id)
                .execute(&mut **tx)
                .await?;
            if let Some(tombstone) = tombstone {
                // An ID deleted again has the same keys, or it could not have come back, but
                // its old tombstone may hash only the signing key (v1). Keep the one that
                // covers both, as memory does, so that the encryption key is checked after a
                // restart too (review of 2026-12-20, S10).
                sqlx::query(
                    "INSERT INTO deleted_identities (id_hash, key_hash) VALUES ($1, $2)
                     ON CONFLICT (id_hash) DO UPDATE SET key_hash = EXCLUDED.key_hash",
                )
                .bind(tombstone.id_hash.as_slice())
                .bind(tombstone.key_hash.as_slice())
                .execute(&mut **tx)
                .await?;
            }
        }
        Record::Revocation(revocation) => {
            sqlx::query(
                "INSERT INTO revoked_identities (id_hash, signature) VALUES ($1, $2)
                 ON CONFLICT (id_hash) DO NOTHING",
            )
            .bind(revocation.id_hash.as_slice())
            .bind(revocation.signature.as_slice())
            .execute(&mut **tx)
            .await?;
        }
        Record::NoFriendship(a, b) => {
            sqlx::query("DELETE FROM friendships WHERE identity_a = $1 AND identity_b = $2")
                .bind(a)
                .bind(b)
                .execute(&mut **tx)
                .await?;
        }
    }
    Ok(())
}

/// Writes what is dirty now. On failure the keys are dirty again.
pub async fn flush(hub: &Hub, store: &Store) -> Result<usize, sqlx::Error> {
    let _writing = store.writing.lock().await;
    flush_locked(hub, store).await
}

async fn flush_locked(hub: &Hub, store: &Store) -> Result<usize, sqlx::Error> {
    let batch = hub.take_dirty();
    if batch.is_empty() {
        return Ok(0);
    }
    let records: Vec<Record> = batch.iter().filter_map(|(_, record)| *record).collect();
    match store.write(&records).await {
        Ok(()) => Ok(records.len()),
        Err(error) => {
            hub.mark_dirty(batch.into_iter().map(|(key, _)| key));
            Err(error)
        }
    }
}

/// The writer: runs until the task is dropped.
pub async fn persist_loop(hub: Arc<Hub>, store: Store, notify: Arc<Notify>) {
    let mut backoff = Duration::from_millis(500);
    loop {
        notify.notified().await;
        while let Err(error) = flush(&hub, &store).await {
            tracing::error!(%error, pending = hub.dirty_count(), "database write failed; retrying");
            tokio::time::sleep(backoff).await;
            backoff = (backoff * 2).min(Duration::from_secs(30));
        }
        backoff = Duration::from_millis(500);
    }
}

/// On shutdown: stops the writer between batches, then writes what is left, trying for up
/// to `limit`.
pub async fn flush_before_exit(hub: &Hub, store: &Store, writer: JoinHandle<()>, limit: Duration) {
    let _writing = store.writing.lock().await;
    writer.abort();
    let result = tokio::time::timeout(limit, async {
        while let Err(error) = flush_locked(hub, store).await {
            tracing::error!(%error, "database write failed during shutdown; retrying");
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
    })
    .await;
    if result.is_err() {
        tracing::error!(
            pending = hub.dirty_count(),
            "changes could not be saved before exit"
        );
    }
}
