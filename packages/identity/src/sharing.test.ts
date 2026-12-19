import type { FriendInfo, FriendPermissions } from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import type { ApiResult } from './friends-client.ts';
import { reconcile } from './friendship.ts';
import { DEFAULT_PERMISSIONS, narrower, reconcileSwitch, syncPermissions } from './sharing.ts';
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

describe('reconcileSwitch', () => {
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
