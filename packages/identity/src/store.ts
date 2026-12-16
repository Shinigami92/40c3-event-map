import type { IdentityKeys } from '@event-map/crypto';
import type { FriendPermissions } from '@event-map/protocol';

/*
 * Where the identity and the pinned friend keys live on the device (SPEC.md §9, "Local key
 * storage"): IndexedDB in the browser, holding the `CryptoKey` objects themselves
 * (structured clone). Never `localStorage`, never the server.
 */

export interface StoredIdentity extends IdentityKeys {
  /** When it was created on this device (ms since epoch). */
  createdAt: number;
  /** Whether the server accepted the registration. */
  registered: boolean;
}

/** A friend's keys as this device saw and accepted them (docs/CRYPTOGRAPHY.md). */
export interface PinnedFriend {
  identityId: string;
  /** Ed25519 public key, base64url. */
  signingKey: string;
  /** X25519 public key, base64url. */
  encryptionKey: string;
  /** Chosen by this user; stays on the device. */
  name: string;
  /** This user checked the key in person: by scanning their QR code or comparing the
   * safety number. Nothing is ever encrypted to an unverified key. */
  verified: boolean;
  addedAt: number;
  /** This user's sharing settings for the friend, decided here (`sharing.ts`). Missing in
   * pins saved before they were kept on the device. */
  permissions?: FriendPermissions;
  /** The server confirmed `permissions`. */
  permissionsSynced?: boolean;
}

export interface IdentityStore {
  load(): Promise<StoredIdentity | null>;
  save(identity: StoredIdentity): Promise<void>;
  /** Deletes the identity (and the pinned friends) from this device. It cannot be
   * recovered. */
  clear(): Promise<void>;
}

export interface PinStore {
  all(): Promise<PinnedFriend[]>;
  save(friend: PinnedFriend): Promise<void>;
  remove(identityId: string): Promise<void>;
  clear(): Promise<void>;
}

export class MemoryIdentityStore implements IdentityStore {
  #identity: StoredIdentity | null = null;
  async load() {
    return this.#identity;
  }
  async save(identity: StoredIdentity) {
    this.#identity = identity;
  }
  async clear() {
    this.#identity = null;
  }
}

export class MemoryPinStore implements PinStore {
  readonly #pins = new Map<string, PinnedFriend>();
  async all() {
    return [...this.#pins.values()];
  }
  async save(friend: PinnedFriend) {
    this.#pins.set(friend.identityId, { ...friend });
  }
  async remove(identityId: string) {
    this.#pins.delete(identityId);
  }
  async clear() {
    this.#pins.clear();
  }
}

const DATABASE = 'event-map-identity';
const IDENTITY = 'identity';
const FRIENDS = 'friends';
const KEY = 'current';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

let database: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  database ??= new Promise((resolve, reject) => {
    const opening = indexedDB.open(DATABASE, 2);
    opening.onupgradeneeded = () => {
      const db = opening.result;
      if (!db.objectStoreNames.contains(IDENTITY)) db.createObjectStore(IDENTITY);
      if (!db.objectStoreNames.contains(FRIENDS)) {
        db.createObjectStore(FRIENDS, { keyPath: 'identityId' });
      }
    };
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
  return database;
}

async function store(name: string, mode: IDBTransactionMode) {
  return (await open()).transaction(name, mode).objectStore(name);
}

/** Browser storage. Ask for persistent storage too (`navigator.storage.persist()`). */
export class IndexedDbIdentityStore implements IdentityStore {
  async load(): Promise<StoredIdentity | null> {
    return (
      ((await request((await store(IDENTITY, 'readonly')).get(KEY))) as StoredIdentity) ?? null
    );
  }

  async save(identity: StoredIdentity): Promise<void> {
    await request((await store(IDENTITY, 'readwrite')).put(identity, KEY));
  }

  async clear(): Promise<void> {
    await request((await store(IDENTITY, 'readwrite')).delete(KEY));
    await request((await store(FRIENDS, 'readwrite')).clear());
  }
}

export class IndexedDbPinStore implements PinStore {
  async all(): Promise<PinnedFriend[]> {
    return (await request((await store(FRIENDS, 'readonly')).getAll())) as PinnedFriend[];
  }

  async save(friend: PinnedFriend): Promise<void> {
    await request((await store(FRIENDS, 'readwrite')).put(friend));
  }

  async remove(identityId: string): Promise<void> {
    await request((await store(FRIENDS, 'readwrite')).delete(identityId));
  }

  async clear(): Promise<void> {
    await request((await store(FRIENDS, 'readwrite')).clear());
  }
}
