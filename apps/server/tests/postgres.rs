//! Persistence against a real PostgreSQL (SPEC.md §14). Ignored by a plain `cargo test`, so
//! that a run without a database reports them as not run instead of as passed. With
//! `pnpm db:up`:
//!
//! ```sh
//! DATABASE_URL=postgres://event_map:event_map@127.0.0.1:5432/event_map \
//!   cargo test -p event-map-server -- --include-ignored
//! ```
//!
//! Each test works in its own schema, which it drops at the end.

use ed25519_dalek::{Signer as _, SigningKey};
use event_map_server::auth::revoke_message;
use event_map_server::hub::{self, IdentityKeys, LocationKey, Permissions, RegisterError};
use event_map_server::location_keys::certificate_bytes;
use event_map_server::protocol::LocationPrecision;
use event_map_server::store::{self, Store};
use event_map_server::{Config, Hub};
use sqlx::AssertSqlSafe;
use sqlx::postgres::{PgConnectOptions, PgPoolOptions};
use uuid::Uuid;

struct TestDb {
    admin: sqlx::PgPool,
    options: PgConnectOptions,
    schema: String,
}

impl TestDb {
    async fn new() -> Self {
        // Never a silent pass: without a database these tests are ignored, not run.
        let url = std::env::var("DATABASE_URL")
            .expect("DATABASE_URL is not set (these tests run only with --include-ignored)");
        let options: PgConnectOptions = url.parse().expect("DATABASE_URL");
        let admin = PgPoolOptions::new()
            .max_connections(1)
            .connect_with(options.clone())
            .await
            .expect("connect to DATABASE_URL");
        let schema = format!("test_{}", Uuid::new_v4().simple());
        // The name is generated from a UUID, never from input.
        sqlx::raw_sql(AssertSqlSafe(format!("CREATE SCHEMA {schema}")))
            .execute(&admin)
            .await
            .unwrap();
        let options = options.options([("search_path", schema.as_str())]);
        Self {
            admin,
            options,
            schema,
        }
    }

    async fn store(&self) -> Store {
        let pool = PgPoolOptions::new()
            .max_connections(2)
            .connect_with(self.options.clone())
            .await
            .unwrap();
        Store::from_pool(pool)
    }

    /// Like a server start: migrate and load.
    async fn start(&self) -> (Hub, Store) {
        let store = self.store().await;
        store.migrate().await.unwrap();
        let snapshot = store.load().await.unwrap();
        let (hub, _notify) = Hub::with_snapshot(Config::default(), snapshot);
        (hub, store)
    }

    async fn drop_schema(self) {
        sqlx::raw_sql(AssertSqlSafe(format!(
            "DROP SCHEMA {} CASCADE",
            self.schema
        )))
        .execute(&self.admin)
        .await
        .unwrap();
    }
}

fn keys(seed: u8) -> IdentityKeys {
    IdentityKeys {
        signing: [seed; 32],
        encryption: [seed.wrapping_add(1); 32],
    }
}

fn register(hub: &Hub, seed: u8) -> Uuid {
    let id = Uuid::new_v4();
    hub.register_identity(id, keys(seed)).unwrap();
    id
}

/// A registered identity that can sign location-key certificates.
fn signer(hub: &Hub, seed: u8) -> (Uuid, SigningKey) {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let id = Uuid::new_v4();
    let keys = IdentityKeys {
        signing: key.verifying_key().to_bytes(),
        encryption: [seed; 32],
    };
    hub.register_identity(id, keys).unwrap();
    (id, key)
}

fn location_key(id: Uuid, key: &SigningKey, valid_for_ms: i64) -> LocationKey {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap();
    let mut location_key = LocationKey {
        key_id: Uuid::new_v4(),
        not_after: i64::try_from(now.as_millis()).unwrap() + valid_for_ms,
        public_key: rand::random(),
        signature: [0; 64],
    };
    location_key.signature = key.sign(&certificate_bytes(id, &location_key)).to_bytes();
    location_key
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn location_keys_survive_a_restart_and_go_when_expired_or_with_their_identity() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let ((alice, alice_key), (bob, bob_key)) = (signer(&hub, 1), signer(&hub, 2));
    hub.befriend(alice, bob, true);
    let hour = 60 * 60 * 1000;
    let first = location_key(alice, &alice_key, hour);
    let short = location_key(alice, &alice_key, 300);
    let bobs = location_key(bob, &bob_key, hour);
    for (id, key) in [(alice, first), (alice, short), (bob, bobs)] {
        hub.add_location_key(id, key).unwrap();
    }
    store::flush(&hub, &store).await.unwrap();
    // Stored twice changes nothing.
    hub.mark_dirty([hub::DirtyKey::LocationKey(alice, first.key_id)]);
    store::flush(&hub, &store).await.unwrap();
    let mut stored = store.load().await.unwrap().location_keys;
    stored.sort_by_key(|&(_, key)| key.key_id);
    let mut expected = vec![(alice, first), (alice, short), (bob, bobs)];
    expected.sort_by_key(|&(_, key)| key.key_id);
    assert_eq!(stored, expected);

    // A restart: friends get the keys again.
    let (hub, store) = db.start().await;
    let alices_friend = &hub.friends(alice)[0];
    assert_eq!(alices_friend.location_keys, vec![bobs]);

    // The expired one is deleted by the sweep.
    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
    hub.sweep();
    store::flush(&hub, &store).await.unwrap();
    let mut stored = store.load().await.unwrap().location_keys;
    stored.sort_by_key(|&(_, key)| key.key_id);
    let mut expected = vec![(alice, first), (bob, bobs)];
    expected.sort_by_key(|&(_, key)| key.key_id);
    assert_eq!(stored, expected);

    // Deleting the identity deletes its keys.
    assert!(hub.delete_identity(alice));
    store::flush(&hub, &store).await.unwrap();
    assert_eq!(store.load().await.unwrap().location_keys, vec![(bob, bobs)]);
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn identities_friendships_and_permissions_survive_a_restart() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let (alice, bob, carol) = (register(&hub, 1), register(&hub, 2), register(&hub, 3));
    assert!(hub.befriend(alice, bob, true));
    assert!(hub.befriend(alice, carol, false));
    assert!(hub.verify_friend(carol, alice));
    let alice_for_bob = Permissions {
        share_my_location: false,
        location_precision: LocationPrecision::Approximate,
        ..Permissions::DEFAULT
    };
    assert!(hub.set_permissions(alice, bob, alice_for_bob));
    hub.set_sharing(bob, false);
    assert_eq!(store::flush(&hub, &store).await.unwrap(), 5);
    assert_eq!(hub.dirty_count(), 0);
    drop(hub);

    let (hub, store) = db.start().await;
    assert_eq!(hub.identity_keys(alice), Some(keys(1)));
    assert_eq!(hub.sharing(bob), Some(false));
    assert_eq!(hub.sharing(alice), Some(true));
    let friends = hub.friends(alice);
    let bob_record = friends.iter().find(|f| f.id == bob).unwrap();
    assert_eq!(bob_record.permissions, alice_for_bob);
    assert!(bob_record.verified_by_me && bob_record.verified_by_them);
    let carol_record = friends.iter().find(|f| f.id == carol).unwrap();
    assert!(!carol_record.verified_by_me && carol_record.verified_by_them);
    assert_eq!(
        hub.permissions(bob, alice),
        Some(Permissions::DEFAULT),
        "each direction is its own"
    );

    // Ending a friendship deletes its row, with both sides' settings.
    assert!(hub.unfriend(bob, alice));
    store::flush(&hub, &store).await.unwrap();
    let (hub, _store) = db.start().await;
    assert!(hub.friends(alice).iter().all(|f| f.id != bob));
    assert_eq!(hub.friends(alice).len(), 1);
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn a_failed_write_is_kept_and_retried() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let alice = register(&hub, 1);
    let bob = register(&hub, 2);
    hub.befriend(alice, bob, true);
    // The database goes away: the changes stay dirty.
    store.pool().close().await;
    assert!(store::flush(&hub, &store).await.is_err());
    assert_eq!(hub.dirty_count(), 3);
    // And they are written once it is back.
    let store = db.store().await;
    assert_eq!(store::flush(&hub, &store).await.unwrap(), 3);
    let snapshot = store.load().await.unwrap();
    assert_eq!(snapshot.identities.len(), 2);
    assert_eq!(snapshot.friendships.len(), 1);
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn identities_without_keys_are_not_stored() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let (dev, other) = (hub.create_identity(), register(&hub, 1));
    hub.befriend(dev, other, true);
    assert_eq!(store::flush(&hub, &store).await.unwrap(), 1);
    let snapshot = store.load().await.unwrap();
    assert_eq!(snapshot.identities.len(), 1);
    assert!(snapshot.friendships.is_empty());
    // Migrating again changes nothing.
    store.migrate().await.unwrap();
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn deleting_an_identity_deletes_its_row_and_friendships() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let (alice, bob, carol) = (register(&hub, 1), register(&hub, 2), register(&hub, 3));
    hub.befriend(alice, bob, true);
    hub.befriend(bob, carol, true);
    store::flush(&hub, &store).await.unwrap();
    assert!(hub.delete_identity(bob));
    store::flush(&hub, &store).await.unwrap();
    let snapshot = store.load().await.unwrap();
    let ids: Vec<Uuid> = snapshot.identities.iter().map(|i| i.id).collect();
    assert_eq!(ids.len(), 2);
    assert!(!ids.contains(&bob));
    assert!(snapshot.friendships.is_empty());
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn a_deleted_id_comes_back_only_with_its_own_key_after_a_restart() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let bob = register(&hub, 2);
    assert!(hub.delete_identity(bob));
    store::flush(&hub, &store).await.unwrap();
    let snapshot = store.load().await.unwrap();
    assert!(snapshot.identities.is_empty());
    assert_eq!(snapshot.tombstones.len(), 1);
    drop(hub);

    let (hub, store) = db.start().await;
    assert!(hub.register_identity(bob, keys(9)).is_err());
    assert!(hub.register_identity(bob, keys(2)).is_ok());
    store::flush(&hub, &store).await.unwrap();
    assert_eq!(store.load().await.unwrap().identities.len(), 1);
    db.drop_schema().await;
}

/// A tombstone from before the key hash covered both keys (v1) accepts any encryption key.
/// Deleting the ID again must replace it in the database, not only in memory (review of
/// 2026-12-20, S10).
#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn deleting_an_id_again_replaces_its_old_tombstone() {
    use sha2::{Digest as _, Sha256};
    let db = TestDb::new().await;
    // Creates the tables.
    drop(db.start().await);
    let bob = Uuid::new_v4();
    let id_hash: [u8; 32] = Sha256::new()
        .chain_update(b"event-map/tombstone-id/v1\0")
        .chain_update(bob.as_bytes())
        .finalize()
        .into();
    let v1: [u8; 32] = Sha256::new()
        .chain_update(b"event-map/tombstone-key/v1\0")
        .chain_update(bob.as_bytes())
        .chain_update(keys(2).signing)
        .finalize()
        .into();
    let pool = PgPoolOptions::new()
        .max_connections(1)
        .connect_with(db.options.clone())
        .await
        .unwrap();
    sqlx::query("INSERT INTO deleted_identities (id_hash, key_hash) VALUES ($1, $2)")
        .bind(id_hash.as_slice())
        .bind(v1.as_slice())
        .execute(&pool)
        .await
        .unwrap();
    pool.close().await;
    let other_encryption = IdentityKeys {
        encryption: [9; 32],
        ..keys(2)
    };

    // The v1 tombstone lets the ID come back with its signing key, and deleting it again
    // writes the tombstone that covers both keys.
    let (hub, store) = db.start().await;
    hub.register_identity(bob, keys(2)).unwrap();
    store::flush(&hub, &store).await.unwrap();
    assert!(hub.delete_identity(bob));
    store::flush(&hub, &store).await.unwrap();
    drop(hub);

    let (hub, store) = db.start().await;
    let snapshot = store.load().await.unwrap();
    assert_eq!(snapshot.tombstones.len(), 1);
    assert_eq!(
        snapshot.tombstones[0].key_hash,
        hub::Tombstone::new(bob, &keys(2)).key_hash
    );
    assert!(hub.register_identity(bob, other_encryption).is_err());
    assert!(hub.register_identity(bob, keys(2)).is_ok());
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn a_revoked_id_never_comes_back_after_a_restart() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let ((alice, alice_key), (bob, _)) = (signer(&hub, 1), signer(&hub, 2));
    hub.befriend(alice, bob, true);
    store::flush(&hub, &store).await.unwrap();
    let keys = hub.identity_keys(alice).unwrap();
    let signature = alice_key.sign(&revoke_message(alice, &keys)).to_bytes();
    hub.revoke_identity(alice, &keys, signature).unwrap();
    store::flush(&hub, &store).await.unwrap();
    let snapshot = store.load().await.unwrap();
    assert_eq!(snapshot.identities.len(), 1);
    assert!(snapshot.friendships.is_empty());
    assert_eq!(snapshot.revocations.len(), 1);
    assert_eq!(snapshot.revocations[0].signature, signature);
    drop(hub);

    let (hub, store) = db.start().await;
    assert_eq!(
        hub.register_identity(alice, keys),
        Err(RegisterError::Revoked)
    );
    // Friends who were offline still get the notice.
    assert_eq!(hub.revocations(&[alice, bob]), vec![(alice, signature)]);
    // Revoking again writes nothing new.
    hub.revoke_identity(alice, &keys, signature).unwrap();
    assert_eq!(store::flush(&hub, &store).await.unwrap(), 0);
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn the_last_active_day_survives_a_restart_and_inactive_identities_go() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let (alice, bob) = (register(&hub, 1), register(&hub, 2));
    hub.befriend(alice, bob, true);
    store::flush(&hub, &store).await.unwrap();
    let snapshot = store.load().await.unwrap();
    assert!(
        snapshot
            .identities
            .iter()
            .all(|i| i.active_on == hub::today())
    );
    drop(hub);

    // Sixty days later, after a restart, neither has signed in since.
    let (hub, store) = db.start().await;
    assert_eq!(hub.delete_inactive(hub::today() + 60, 60), 2);
    store::flush(&hub, &store).await.unwrap();
    let snapshot = store.load().await.unwrap();
    assert!(snapshot.identities.is_empty());
    assert!(snapshot.friendships.is_empty());
    db.drop_schema().await;
}

#[tokio::test]
#[ignore = "needs PostgreSQL: set DATABASE_URL and pass --include-ignored"]
async fn one_owner_at_a_time_and_delete_all() {
    let db = TestDb::new().await;
    let (hub, store) = db.start().await;
    let owner = store.claim().await.unwrap();
    // A second server (or the delete command) on the same tables is refused.
    let other = db.store().await;
    assert!(matches!(other.claim().await, Err(store::ClaimError::InUse)));
    register(&hub, 1);
    let (alice, bob) = (register(&hub, 2), register(&hub, 3));
    hub.befriend(alice, bob, true);
    // A location key, which goes with its identity.
    let (dave, dave_key) = signer(&hub, 5);
    hub.add_location_key(dave, location_key(dave, &dave_key, 60_000))
        .unwrap();
    // A tombstone, which goes too.
    let carol = register(&hub, 4);
    hub.delete_identity(carol);
    // And a revocation.
    let (erin, erin_key) = signer(&hub, 6);
    let erin_keys = hub.identity_keys(erin).unwrap();
    let signature = erin_key.sign(&revoke_message(erin, &erin_keys)).to_bytes();
    hub.revoke_identity(erin, &erin_keys, signature).unwrap();
    store::flush(&hub, &store).await.unwrap();
    let before = store.load().await.unwrap();
    assert_eq!(before.tombstones.len(), 2);
    assert_eq!(before.revocations.len(), 1);
    assert_eq!(before.location_keys.len(), 1);
    drop(owner);
    // Released when the owner goes away (its connection closes).
    let mut claimed = None;
    for _ in 0..50 {
        if let Ok(ownership) = other.claim().await {
            claimed = Some(ownership);
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert!(claimed.is_some());
    assert_eq!(other.delete_all().await.unwrap(), (4, 1));
    assert_eq!(other.load().await.unwrap(), Default::default());
    db.drop_schema().await;
}
