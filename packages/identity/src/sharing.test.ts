import type { FriendInfo, FriendPermissions } from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from './friends-client.ts';
import { reconcile } from './friendship.ts';
import {
  DEFAULT_PERMISSIONS,
  devicePermissions,
  narrower,
  reconcileSwitch,
  syncPermissions,
} from './sharing.ts';
import { MemoryPinStore, type PinnedFriend } from './store.ts';

const closed: FriendPermissions = {
  shareMyLocation: false,
  allowViewingTheirLocation: false,
  shareOnlyWhileActive: true,
  locationPrecision: 'approximate',
};

const pin = (id: string, extra: Partial<PinnedFriend> = {}): PinnedFriend => ({
  identityId: id,
  signingKey: `sign-${id}`,
  encryptionKey: `enc-${id}`,
  name: id,
  verified: true,
  addedAt: 0,
  ...extra,
});

const server = (id: string, permissions: FriendPermissions): FriendInfo => ({
  identity: { identityId: id, signingKey: `sign-${id}`, encryptionKey: `enc-${id}` },
  verifiedByMe: true,
  verifiedByThem: true,
  locationKeys: [],
  profile: null,
  myProfileVersion: null,
  permissions,
});

function fakeClient(ok = true) {
  const uploads: [string, FriendPermissions][] = [];
  return {
    uploads,
    async setPermissions(id: string, permissions: FriendPermissions): Promise<ApiResult<void>> {
      uploads.push([id, permissions]);
      return ok ? { ok: true, value: undefined } : { ok: false, error: 'unreachable' };
    },
  };
}

async function setUp(pins: PinnedFriend[], infos: FriendInfo[]) {
  const store = new MemoryPinStore();
  for (const p of pins) await store.save(p);
  return { store, entries: reconcile(infos, await store.all(), 0) };
}

describe('narrower', () => {
  it('never widens either side', () => {
    expect(narrower(DEFAULT_PERMISSIONS, closed)).toEqual(closed);
    expect(narrower(closed, DEFAULT_PERMISSIONS)).toEqual(closed);
    expect(narrower(DEFAULT_PERMISSIONS, DEFAULT_PERMISSIONS)).toEqual(DEFAULT_PERMISSIONS);
  });

  it('takes a value that is not what the server should send as the private one', () => {
    // Truthy and falsy values that are no booleans, as a server might send them.
    const junk = {
      shareMyLocation: 'yes',
      allowViewingTheirLocation: 1,
      shareOnlyWhileActive: 0,
      locationPrecision: 'PRECISE',
    } as unknown as FriendPermissions;
    const closed: FriendPermissions = {
      shareMyLocation: false,
      allowViewingTheirLocation: false,
      shareOnlyWhileActive: true,
      locationPrecision: 'approximate',
    };
    expect(narrower(junk, DEFAULT_PERMISSIONS)).toEqual(closed);
    expect(narrower(DEFAULT_PERMISSIONS, junk)).toEqual(closed);
    expect(narrower({} as FriendPermissions, DEFAULT_PERMISSIONS)).toEqual(closed);
    // A pin from before the settings were kept here, and a server that sends no settings.
    const pin = { identityId: 'a' } as PinnedFriend;
    expect(devicePermissions(pin, 'all' as unknown as FriendPermissions)).toEqual(
      DEFAULT_PERMISSIONS,
    );
    expect(devicePermissions(pin, junk)).toEqual(closed);
    expect(devicePermissions({ ...pin, permissions: closed }, DEFAULT_PERMISSIONS)).toBe(closed);
  });
});

describe('syncPermissions', () => {
  it('shows and uploads the device settings, not the server copy', async () => {
    const { store, entries } = await setUp(
      [pin('anna', { permissions: closed, permissionsSynced: true })],
      [server('anna', DEFAULT_PERMISSIONS)],
    );
    expect(entries[0]!.permissions).toEqual(closed);
    const client = fakeClient();
    const result = await syncPermissions(entries, store, client);
    expect(client.uploads).toEqual([['anna', closed]]);
    expect(result.changedByServer).toEqual(['anna']);
    expect((await store.all())[0]!.permissions).toEqual(closed);
  });

  it('does not warn about its own upload that failed earlier', async () => {
    const { store, entries } = await setUp(
      [pin('anna', { permissions: closed, permissionsSynced: false })],
      [server('anna', DEFAULT_PERMISSIONS)],
    );
    const result = await syncPermissions(entries, store, fakeClient());
    expect(result.changedByServer).toEqual([]);
    expect((await store.all())[0]!.permissionsSynced).toBe(true);
  });

  it('keeps the device value when the server cannot be reached', async () => {
    const { store, entries } = await setUp(
      [pin('anna', { permissions: closed, permissionsSynced: true })],
      [server('anna', DEFAULT_PERMISSIONS)],
    );
    const result = await syncPermissions(entries, store, fakeClient(false));
    expect(result.pending).toEqual(['anna']);
    expect((await store.all())[0]).toMatchObject({ permissions: closed, permissionsSynced: false });
  });

  it('adopts older settings from the server only as far as the default allows', async () => {
    const { store, entries } = await setUp(
      [pin('anna'), pin('ben')],
      [
        server('anna', closed),
        server('ben', { ...DEFAULT_PERMISSIONS, locationPrecision: 'approximate' }),
      ],
    );
    const client = fakeClient();
    const result = await syncPermissions(entries, store, client);
    expect(client.uploads).toEqual([]);
    expect(result.changedByServer).toEqual([]);
    const saved = Object.fromEntries((await store.all()).map((p) => [p.identityId, p]));
    expect(saved.anna).toMatchObject({ permissions: closed, permissionsSynced: true });
    expect(saved.ben!.permissions!.locationPrecision).toBe('approximate');
  });

  it('leaves friends alone whose key changed or who were never confirmed here', async () => {
    const changed = server('anna', DEFAULT_PERMISSIONS);
    changed.identity.signingKey = 'other';
    const { store, entries } = await setUp(
      [pin('anna', { permissions: closed, permissionsSynced: true })],
      [changed, server('ben', DEFAULT_PERMISSIONS)],
    );
    expect(entries.find((e) => e.identityId === 'ben')!.permissions).toBeNull();
    const client = fakeClient();
    await syncPermissions(entries, store, client);
    expect(client.uploads).toEqual([]);
  });
});

describe('syncPermissions with a list older than the store (C6)', () => {
  /** Uploads Anna's settings, and meanwhile the store changes as `during` says. */
  async function syncWhile(during: (store: MemoryPinStore) => Promise<void>) {
    const { store, entries } = await setUp(
      // Anna's settings need an upload; Ben's only need to be noted as confirmed.
      [
        pin('anna', { permissions: closed, permissionsSynced: true }),
        pin('ben', { verified: false }),
      ],
      [server('anna', DEFAULT_PERMISSIONS), server('ben', DEFAULT_PERMISSIONS)],
    );
    const client = fakeClient();
    const upload = client.setPermissions;
    client.setPermissions = async (id, permissions) => {
      await during(store);
      return upload(id, permissions);
    };
    await syncPermissions(entries, store, client);
    return (await store.all()).find((p) => p.identityId === 'ben');
  }

  it('keeps a verification made since', async () => {
    const ben = await syncWhile((store) => store.save(pin('ben', { verified: true })));
    expect(ben).toMatchObject({ verified: true, permissionsSynced: true });
  });

  it('does not bring back a friend removed since', async () => {
    expect(await syncWhile((store) => store.remove('ben'))).toBeUndefined();
  });

  it('does not put older settings over ones changed since', async () => {
    const ben = await syncWhile((store) =>
      store.save(pin('ben', { permissions: closed, permissionsSynced: false })),
    );
    expect(ben).toMatchObject({ permissions: closed, permissionsSynced: false });
  });

  it('keeps settings changed during their own upload', async () => {
    const { store, entries } = await setUp(
      [pin('anna', { permissions: DEFAULT_PERMISSIONS, permissionsSynced: false })],
      [server('anna', closed)],
    );
    const client = fakeClient();
    const upload = client.setPermissions;
    client.setPermissions = async (id, permissions) => {
      await store.save(pin('anna', { permissions: closed, permissionsSynced: false }));
      return upload(id, permissions);
    };
    await syncPermissions(entries, store, client);
    expect((await store.all())[0]).toMatchObject({ permissions: closed, permissionsSynced: false });
  });
});

describe('reconcileSwitch', () => {
  it('learns nothing from an answer that is not a switch', () => {
    for (const answer of ['true', 1, null, undefined, {}]) {
      expect(reconcileSwitch(null, answer)).toBeNull();
      expect(reconcileSwitch({ active: false, synced: true }, answer)).toBeNull();
    }
  });

  it('adopts the server value once, when the device has none', () => {
    expect(reconcileSwitch(null, false)).toEqual({
      kind: 'keep',
      state: { active: false, synced: true },
    });
  });

  it('uploads the device value when the server differs', () => {
    expect(reconcileSwitch({ active: false, synced: true }, true)).toEqual({
      kind: 'upload',
      state: { active: false, synced: true },
      changedByServer: true,
    });
    expect(reconcileSwitch({ active: false, synced: false }, true)).toMatchObject({
      kind: 'upload',
      changedByServer: false,
    });
  });

  it('marks the device value confirmed when the server agrees', () => {
    expect(reconcileSwitch({ active: true, synced: false }, true)).toEqual({
      kind: 'keep',
      state: { active: true, synced: true },
    });
  });
});
