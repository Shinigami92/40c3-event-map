import { PROFILE_AVATARS } from '@event-map/crypto';
import type { EncryptedProfile, ProfileFor } from '@event-map/protocol';
import { describe, expect, it } from 'vitest';
import type { FriendEntry } from './friendship.ts';
import {
  AVATAR_SYMBOLS,
  NO_PROFILE,
  PROFILE_RETRY_MS,
  ProfileSync,
  avatarSymbol,
  caughtUp,
  changedProfile,
  profileRecipients,
  type OpenedProfile,
  type OwnProfile,
} from './profile-sharing.ts';

/*
 * The own profile and who gets it. Sealing and opening between two devices is tested in
 * location-feed.test.ts.
 */

describe('changedProfile', () => {
  it('raises the version by one with every change, and only then', () => {
    const first = changedProfile(NO_PROFILE, { name: 'Ada', avatar: 0 });
    expect(first).toEqual({ version: 1, name: 'Ada', avatar: 0 });
    expect(changedProfile(first!, { name: 'Ada', avatar: 0 })).toBe(first);
    expect(changedProfile(first!, { name: 'Ada', avatar: 2 })).toEqual({
      version: 2,
      name: 'Ada',
      avatar: 2,
    });
    // Taking the name back is a change that is sent.
    expect(changedProfile(first!, { name: '', avatar: 0 })).toEqual({
      version: 2,
      name: '',
      avatar: 0,
    });
    // Never set and still empty: nothing to send.
    expect(changedProfile(NO_PROFILE, { name: '  ', avatar: 0 })).toBe(NO_PROFILE);
  });

  it('trims and normalizes what the user typed, and refuses what friends would refuse', () => {
    const decomposed = `Rene${String.fromCodePoint(0x301)}`;
    const composed = `Ren${String.fromCodePoint(0xe9)}`;
    expect(changedProfile(NO_PROFILE, { name: `  ${decomposed} `, avatar: 0 })?.name).toBe(
      composed,
    );
    expect(changedProfile(NO_PROFILE, { name: 'a'.repeat(41), avatar: 0 })).toBeNull();
    const override = `Ada${String.fromCodePoint(0x202e)}B`;
    expect(changedProfile(NO_PROFILE, { name: override, avatar: 0 })).toBeNull();
  });
});

describe('profileRecipients', () => {
  const entry = (id: string, status: FriendEntry['status'], held: number | null): FriendEntry =>
    ({
      identityId: id,
      status,
      server: status === 'ended' ? null : { myProfileVersion: held },
    }) as FriendEntry;
  const entries = [
    entry('new', 'verified', null),
    entry('old', 'verified', 2),
    entry('current', 'verified', 3),
    entry('ahead', 'verified', 4),
    entry('waiting', 'awaiting-their-check', null),
    entry('unverified', 'unverified', null),
    entry('changed', 'key-changed', null),
    entry('ended', 'ended', null),
  ];

  it('are the verified friends for whom the server holds another version', () => {
    const own = { version: 3, name: 'Ada', avatar: 0 };
    expect(profileRecipients(entries, own)).toEqual(['new', 'old', 'ahead']);
  });

  it('get a version above every one the server holds', () => {
    // This device lost its profile and started again, while friends keep version 4: they
    // would ignore 3.
    const own = { version: 3, name: 'Ada', avatar: 0 };
    expect(caughtUp(own, entries)).toEqual({ version: 5, name: 'Ada', avatar: 0 });
    // Nothing ahead: the same profile, not a new version.
    expect(caughtUp({ ...own, version: 4 }, entries)).toEqual({ ...own, version: 4 });
    const current = { ...own, version: 9 };
    expect(caughtUp(current, entries)).toBe(current);
    // No profile set: nothing to raise.
    expect(caughtUp(NO_PROFILE, entries)).toBe(NO_PROFILE);
    // What a server may send in place of a version changes nothing.
    for (const held of ['7', 7.5, -1, 2 ** 40, Number.MAX_SAFE_INTEGER, null, {}]) {
      const junk = [entry('x', 'verified', held as never)];
      expect(caughtUp(own, junk), String(held)).toBe(own);
    }
    // At most the highest version the server takes.
    expect(caughtUp(own, [entry('x', 'verified', 2 ** 40 - 1)]).version).toBe(2 ** 40);
  });

  it('are nobody while no profile was ever set', () => {
    expect(profileRecipients(entries, NO_PROFILE)).toEqual([]);
  });
});

describe('avatars', () => {
  it('are as many distinct symbols as the protocol has numbers for', () => {
    expect(AVATAR_SYMBOLS).toHaveLength(PROFILE_AVATARS);
    expect(new Set(AVATAR_SYMBOLS).size).toBe(PROFILE_AVATARS);
    expect(avatarSymbol(1)).toBe(String.fromCodePoint(0x1f680));
    expect(avatarSymbol(16)).toBe(String.fromCodePoint(0x1f335));
    for (const none of [0, 17, -1, 1.5]) expect(avatarSymbol(none)).toBeNull();
  });
});

describe('ProfileSync', () => {
  const KEY = '8f0e1d2c-3b4a-4958-8776-655443322110';
  const sealedFor = (version: number, keyId = KEY): EncryptedProfile => ({
    profileVersion: version,
    keyId,
    ciphertext: 'A'.repeat(368),
  });
  const friend = (
    id: string,
    over: { status?: FriendEntry['status']; held?: number | null; theirs?: unknown } = {},
  ): FriendEntry =>
    ({
      identityId: id,
      status: over.status ?? 'verified',
      pin: { identityId: id, verified: (over.status ?? 'verified') !== 'unverified' },
      server: { myProfileVersion: over.held ?? null, profile: over.theirs ?? null },
    }) as FriendEntry;

  function setUp(own: OwnProfile = { version: 1, name: 'Ada', avatar: 0 }) {
    const state = {
      own,
      now: 1_000_000,
      uploads: [] as ProfileFor[][],
      uploadOk: true,
      opened: [] as string[],
      saved: [] as [string, number][],
      withoutKey: new Set<string>(),
      answer: (version: number): OpenedProfile => ({
        ok: true,
        profile: { version, name: 'Bob', avatar: 2 },
      }),
    };
    const sync = new ProfileSync({
      seal: async (friendId, profile) =>
        state.withoutKey.has(friendId) ? null : sealedFor(profile.version),
      open: async (friendId, encrypted) => {
        state.opened.push(friendId);
        return state.answer((encrypted as EncryptedProfile).profileVersion);
      },
      upload: async (profiles) => {
        state.uploads.push(profiles);
        return { ok: state.uploadOk };
      },
      save: async (friendId, profile) => state.saved.push([friendId, profile.version]),
      own: () => state.own,
      replaceOwn: (profile) => (state.own = profile),
      now: () => state.now,
    });
    const recipients = () => state.uploads.map((upload) => upload.map((p) => p.recipientId));
    return { state, sync, recipients };
  }

  it('sends the own profile to the friends who do not have it, once', async () => {
    const { state, sync, recipients } = setUp();
    const entries = [
      friend('new'),
      friend('has', { held: 1 }),
      friend('unverified', { status: 'unverified' }),
      friend('waiting', { status: 'awaiting-their-check' }),
    ];
    await sync.sync(entries);
    expect(recipients()).toEqual([['new']]);
    expect(state.uploads[0]![0]!.profile.profileVersion).toBe(1);
    // The friend list still says "none held" until it is loaded again: not sent again.
    await sync.sync(entries);
    expect(recipients()).toEqual([['new']]);
    // After a while it is, in case the server dropped it.
    state.now += PROFILE_RETRY_MS;
    await sync.sync(entries);
    expect(recipients()).toEqual([['new'], ['new']]);
    // A change goes out at once.
    state.own = { version: 2, name: 'Ada L.', avatar: 0 };
    await sync.sync(entries);
    expect(recipients().at(-1)).toEqual(['new', 'has']);
    expect(state.uploads.at(-1)![0]!.profile.profileVersion).toBe(2);
  });

  it('sends nothing while no profile was set', async () => {
    const { sync, recipients } = setUp(NO_PROFILE);
    await sync.sync([friend('a'), friend('b')]);
    expect(recipients()).toEqual([]);
  });

  it('tries again after an upload that failed, and skips friends without a key', async () => {
    const { state, sync, recipients } = setUp();
    state.uploadOk = false;
    state.withoutKey.add('b');
    const entries = [friend('a'), friend('b')];
    await sync.sync(entries);
    await sync.sync(entries);
    expect(recipients()).toEqual([['a'], ['a']]);
    state.uploadOk = true;
    state.withoutKey.clear();
    await sync.sync(entries);
    expect(recipients().at(-1)).toEqual(['a', 'b']);
    await sync.sync(entries);
    expect(recipients()).toHaveLength(3);
  });

  it('sends at most 64 in one request', async () => {
    const { sync, recipients } = setUp();
    await sync.sync(Array.from({ length: 70 }, (_, i) => friend(`f${i}`)));
    expect(recipients().map((ids) => ids.length)).toEqual([64, 6]);
  });

  it('raises its version above one the server holds', async () => {
    const { state, sync } = setUp({ version: 1, name: 'Ada', avatar: 0 });
    await sync.sync([friend('a', { held: 7 })]);
    expect(state.own).toEqual({ version: 8, name: 'Ada', avatar: 0 });
    expect(state.uploads[0]![0]!.profile.profileVersion).toBe(8);
  });

  it('opens and stores the profiles of friends this user verified', async () => {
    const { state, sync } = setUp(NO_PROFILE);
    await sync.sync([
      friend('a', { theirs: sealedFor(3) }),
      friend('b', { status: 'unverified', theirs: sealedFor(1) }),
      friend('c'),
      // Verified here, the friend has not compared yet: what the server hands out for them
      // is still checked against the pin.
      friend('d', { status: 'awaiting-their-check', theirs: sealedFor(2) }),
      friend('e', { theirs: { profileVersion: 1 } }),
    ]);
    expect(state.opened).toEqual(['a', 'd']);
    expect(state.saved).toEqual([
      ['a', 3],
      ['d', 2],
    ]);
  });

  it('does not open again what was refused, but does open another version or key', async () => {
    const { state, sync } = setUp(NO_PROFILE);
    state.answer = () => ({ ok: false, problem: 'signature' });
    const other = '00000000-0000-4000-8000-000000000001';
    await sync.accept('a', sealedFor(3));
    await sync.accept('a', sealedFor(3));
    expect(state.opened).toEqual(['a']);
    await sync.accept('a', sealedFor(4));
    await sync.accept('a', sealedFor(3, other));
    await sync.accept('b', sealedFor(3));
    expect(state.opened).toEqual(['a', 'a', 'a', 'b']);
    expect(state.saved).toEqual([]);
    // "Not newer" costs nothing to find out, and is not remembered.
    state.answer = () => ({ ok: false, problem: 'not-newer' });
    await sync.accept('c', sealedFor(1));
    await sync.accept('c', sealedFor(1));
    expect(state.opened.filter((id) => id === 'c')).toHaveLength(2);
    // Not the form of a profile: never opened.
    for (const junk of [null, 'x', {}, { ...sealedFor(1), ciphertext: 'short' }]) {
      await sync.accept('d', junk);
    }
    expect(state.opened).not.toContain('d');
  });

  it('runs one pass at a time, and once more with the newest list', async () => {
    const { state, sync, recipients } = setUp();
    const first = sync.sync([friend('a')]);
    const second = sync.sync([friend('a'), friend('b')]);
    const third = sync.sync([friend('a'), friend('b'), friend('c')]);
    await Promise.all([first, second, third]);
    // The first list, then the newest; the one in between is skipped.
    expect(recipients()).toEqual([['a'], ['b', 'c']]);
    state.now += PROFILE_RETRY_MS;
    await sync.sync([friend('a')]);
    expect(recipients()).toHaveLength(3);
  });
});
