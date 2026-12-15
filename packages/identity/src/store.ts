import type { IdentityKeys } from '@event-map/crypto';

/*
 * Where the identity lives on the device (SPEC.md §9, "Local key storage"): IndexedDB in the
 * browser, holding the `CryptoKey` objects themselves (structured clone). Never
 * `localStorage`, never the server.
 */

export interface StoredIdentity extends IdentityKeys {
  /** When it was created on this device (ms since epoch). */
  createdAt: number;
  /** Whether the server accepted the registration. */
  registered: boolean;
}

export interface IdentityStore {
  load(): Promise<StoredIdentity | null>;
  save(identity: StoredIdentity): Promise<void>;
  /** Deletes the identity from this device. It cannot be recovered. */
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

const DATABASE = 'event-map-identity';
const STORE = 'identity';
const KEY = 'current';

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

/** Browser storage. Ask for persistent storage too (`navigator.storage.persist()`). */
export class IndexedDbIdentityStore implements IdentityStore {
  #db: Promise<IDBDatabase> | null = null;

  #open(): Promise<IDBDatabase> {
    this.#db ??= new Promise((resolve, reject) => {
      const open = indexedDB.open(DATABASE, 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    return this.#db;
  }

  async #store(mode: IDBTransactionMode) {
    return (await this.#open()).transaction(STORE, mode).objectStore(STORE);
  }

  async load(): Promise<StoredIdentity | null> {
    return ((await request((await this.#store('readonly')).get(KEY))) as StoredIdentity) ?? null;
  }

  async save(identity: StoredIdentity): Promise<void> {
    await request((await this.#store('readwrite')).put(identity, KEY));
  }

  async clear(): Promise<void> {
    await request((await this.#store('readwrite')).delete(KEY));
  }
}
