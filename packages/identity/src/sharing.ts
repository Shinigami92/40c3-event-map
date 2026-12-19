import type { FriendPermissions } from '@event-map/protocol';
import type { FriendsClient } from './friends-client.ts';
import type { FriendEntry } from './friendship.ts';
import type { PinnedFriend, PinStore } from './store.ts';

/*
 * Sharing settings live on the sender's device (docs/CRYPTOGRAPHY.md, "Sharing settings live
 * on the sender's device"). The server keeps a copy to enforce them (SPEC.md §11), but a
 * value from the server never widens sharing or raises precision: where the copies differ,
 * the device's value is uploaded again.
 */

/** The settings for a new friendship (SPEC.md §11: sharing is active by default). */
export const DEFAULT_PERMISSIONS: FriendPermissions = {
  shareMyLocation: true,
  allowViewingTheirLocation: true,
  shareOnlyWhileActive: false,
  locationPrecision: 'precise',
};

/**
 * The more private of two settings: neither can widen what the other allows. One of them may
 * come from the server, so a value that is not what the type says counts as the private one.
 */
export function narrower(a: FriendPermissions, b: FriendPermissions): FriendPermissions {
  return {
    shareMyLocation: a.shareMyLocation === true && b.shareMyLocation === true,
    allowViewingTheirLocation:
      a.allowViewingTheirLocation === true && b.allowViewingTheirLocation === true,
    shareOnlyWhileActive: a.shareOnlyWhileActive !== false || b.shareOnlyWhileActive !== false,
    locationPrecision:
      a.locationPrecision === 'precise' && b.locationPrecision === 'precise'
        ? 'precise'
        : 'approximate',
  };
}

export function samePermissions(a: FriendPermissions, b: FriendPermissions): boolean {
  return (
    a.shareMyLocation === b.shareMyLocation &&
    a.allowViewingTheirLocation === b.allowViewingTheirLocation &&
    a.shareOnlyWhileActive === b.shareOnlyWhileActive &&
    a.locationPrecision === b.locationPrecision
  );
}

/**
 * This device's settings for a friend. Pins saved before the settings were kept here adopt
 * the server's copy, narrowed to the default, so the server cannot widen them.
 */
export function devicePermissions(
  pin: PinnedFriend,
  server: FriendPermissions | null,
): FriendPermissions {
  if (pin.permissions) return pin.permissions;
  // Whatever the server sent in place of settings: an object narrows, anything else is none.
  return typeof server === 'object' && server !== null
    ? narrower(server, DEFAULT_PERMISSIONS)
    : DEFAULT_PERMISSIONS;
}

export interface SyncResult {
  /** Friends whose settings the server reported differently after it had confirmed this
   * device's value: the server changed them, or lost them. They were uploaded again. */
  changedByServer: string[];
  /** Friends whose settings could not be uploaded (offline): tried again on the next sync. */
  pending: string[];
}

/**
 * Makes the server's copy match this device. Friends with a changed key are left alone:
 * nothing is shared with them.
 */
export async function syncPermissions(
  entries: readonly FriendEntry[],
  pins: PinStore,
  client: Pick<FriendsClient, 'setPermissions'>,
): Promise<SyncResult> {
  const result: SyncResult = { changedByServer: [], pending: [] };
  for (const entry of entries) {
    const { pin, server, permissions: mine } = entry;
    if (!pin || !server || !mine || entry.status === 'key-changed') continue;
    // Adopted from the server just now (see `devicePermissions`): no warning for that.
    const synced = pin.permissions !== undefined && pin.permissionsSynced === true;
    if (samePermissions(mine, server.permissions)) {
      if (!synced) await confirmSettings(pins, entry.identityId, mine, true);
      continue;
    }
    if (synced) result.changedByServer.push(entry.identityId);
    const uploaded = await client.setPermissions(entry.identityId, mine);
    await confirmSettings(pins, entry.identityId, mine, uploaded.ok);
    if (!uploaded.ok) result.pending.push(entry.identityId);
  }
  return result;
}

/**
 * Notes on the pin whether the server has `settings`. The pin is read again first: `entries`
 * may be older than the store (review of 2026-12-19, C6). A friend removed since then stays
 * removed, settings changed since then stay as they are (the next sync uploads them), and
 * the rest of the pin, such as a verification, is kept as it is now.
 */
async function confirmSettings(
  pins: PinStore,
  identityId: string,
  settings: FriendPermissions,
  synced: boolean,
): Promise<void> {
  const pin = (await pins.all()).find((p) => p.identityId === identityId);
  if (!pin) return;
  if (pin.permissions && !samePermissions(pin.permissions, settings)) return;
  await pins.save({ ...pin, permissions: settings, permissionsSynced: synced });
}

/** The global switch as this device keeps it. */
export interface DeviceSwitch {
  active: boolean;
  /** The server confirmed this value. */
  synced: boolean;
}

export type SwitchAction =
  /** Keep the device's value; nothing to do. */
  | { kind: 'keep'; state: DeviceSwitch }
  /** Upload the device's value. `changedByServer`: the server had confirmed it before. */
  | { kind: 'upload'; state: DeviceSwitch; changedByServer: boolean };

/**
 * Compares the device's switch with the server's. Without a device value (from before it was
 * kept here), the server's is adopted once: it is either the default (on) or stopped. Null
 * when the server's answer is not a switch at all: nothing is learned from it, and a device
 * without a value keeps sharing off.
 */
export function reconcileSwitch(device: DeviceSwitch | null, server: unknown): SwitchAction | null {
  if (typeof server !== 'boolean') return null;
  if (!device) return { kind: 'keep', state: { active: server, synced: true } };
  if (device.active === server) return { kind: 'keep', state: { ...device, synced: true } };
  return { kind: 'upload', state: device, changedByServer: device.synced };
}
