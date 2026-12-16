import { base64url, fingerprint, publicIdentity } from '@event-map/crypto';
import { describe, expect, it } from 'vitest';
import { AuthClient } from './auth-client.ts';
import { FriendsClient } from './friends-client.ts';
import { InvitationFlow, reconcile } from './friendship.ts';
import { parseLink, type ScannedLink } from './invite-links.ts';
import { IdentityManager } from './manager.ts';
import { MemoryIdentityStore, MemoryPinStore } from './store.ts';

/* The invitation flow of SPEC.md §10 between two clients, against the real server. */
const SERVER = process.env['EVENT_MAP_SERVER_URL'];
const ORIGIN = 'http://localhost:3040';

function browser(): typeof fetch {
  const jar = new Map<string, string>();
  return async (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set('origin', ORIGIN);
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '));
    const response = await fetch(input, { ...init, headers });
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0]!.split('=') as [string, string];
      if (value) jar.set(name, value);
      else jar.delete(name);
    }
    return response;
  };
}

async function person() {
  const fetchImpl = browser();
  const store = new MemoryIdentityStore();
  const auth = new AuthClient({ baseUrl: SERVER!, origin: ORIGIN, fetch: fetchImpl });
  const { identity } = await new IdentityManager(store, auth).create(true);
  const pub = await publicIdentity(identity);
  const client = new FriendsClient({ baseUrl: SERVER!, fetch: fetchImpl });
  const pins = new MemoryPinStore();
  return { id: identity.identityId, client, pins, fp: await fingerprint(pub), pub };
}

async function people() {
  const a = await person();
  const b = await person();
  const flow = (p: typeof a) =>
    new InvitationFlow({
      client: p.client,
      pins: p.pins,
      me: { identity: p.pub, fingerprint: p.fp },
      origin: ORIGIN,
    });
  return { a, b, flowA: flow(a), flowB: flow(b), flow };
}

type Person = Awaited<ReturnType<typeof person>>;

/** A friendship by QR codes in both directions, verified on both sides. */
async function verifiedFriends() {
  const people_ = await people();
  const { flowA, flowB } = people_;
  const shown = await flowA.invite();
  if (shown.step !== 'inviting') throw new Error(shown.step);
  const joined = await flowB.redeem(invite(shown.qrText), true);
  if (joined.step !== 'joined') throw new Error(joined.step);
  await flowB.confirm('Alice');
  await flowA.scanResponse(parseLink(joined.responseText!)!);
  await flowA.confirm('Bob');
  return people_;
}

/** Invites `inviter` → `invitee` again by short code; returns the invitee's joined state. */
async function reinvite(flowInviter: InvitationFlow, flowInvitee: InvitationFlow) {
  const shown = await flowInviter.invite();
  if (shown.step !== 'inviting') throw new Error(shown.step);
  return { shown, invitee: await flowInvitee.redeemCode(shown.code) };
}

const pinOf = async (me: Person, other: Person) =>
  (await me.pins.all()).find((p) => p.identityId === other.id);

const invite = (text: string) => parseLink(text) as ScannedLink & { kind: 'invite' };

describe.skipIf(!SERVER)('invitations against the real server', () => {
  it('QR codes in both directions make a verified friendship', async () => {
    const { a, b, flowA, flowB } = await people();
    const shown = await flowA.invite();
    if (shown.step !== 'inviting') throw new Error(shown.step);

    const joined = await flowB.redeem(invite(shown.qrText), true);
    if (joined.step !== 'joined') throw new Error(JSON.stringify(joined));
    expect(joined.verified).toBe(true);
    expect(joined.peer.identity.identityId).toBe(a.id);

    // Alice learns nothing about Bob until he accepts (SPEC.md §10).
    expect(await flowA.poll()).toMatchObject({ step: 'inviting' });
    expect(await flowB.confirm('Alice')).toMatchObject({ step: 'waiting' });

    // Alice scans Bob's response code.
    const scanned = await flowA.scanResponse(parseLink(joined.responseText!)!);
    expect(scanned).toMatchObject({ step: 'joined', verified: true });

    expect(await flowA.confirm('Bob')).toMatchObject({ step: 'done' });
    expect(await flowB.poll()).toMatchObject({ step: 'done' });

    for (const [me, other] of [
      [a, b],
      [b, a],
    ] as const) {
      const friends = await me.client.friends();
      if (!friends.ok) throw new Error(friends.error);
      const [entry] = reconcile(friends.value, await me.pins.all(), Date.now());
      expect(entry).toMatchObject({ identityId: other.id, status: 'verified' });
    }
  });

  it('a short code gives an unverified friendship until the safety number is compared', async () => {
    const { a, b, flowA, flowB } = await people();
    const shown = await flowA.invite();
    if (shown.step !== 'inviting') throw new Error(shown.step);
    expect(await flowB.redeemCode(shown.code.toLowerCase())).toMatchObject({
      step: 'joined',
      verified: false,
    });
    expect(await flowA.poll()).toMatchObject({ step: 'inviting' });
    await flowB.confirm('Alice');
    expect(await flowA.poll()).toMatchObject({ step: 'joined', verified: false });
    await flowA.confirm('Bob');
    const friends = await a.client.friends();
    if (!friends.ok) throw new Error(friends.error);
    expect(reconcile(friends.value, await a.pins.all(), Date.now())[0]?.status).toBe('unverified');
    expect(b.id).toBe(friends.value[0]?.identity.identityId);
  });

  it('detects a code that does not match the keys the server returns', async () => {
    const { a, flowA, flowB } = await people();
    const shown = await flowA.invite();
    if (shown.step !== 'inviting') throw new Error(shown.step);
    // As if the server swapped Alice's keys: Bob's scanned code no longer matches.
    const link = invite(shown.qrText);
    const tampered = { ...link, commitment: link.commitment.map((x) => x ^ 1) };
    expect(await flowB.redeem(tampered, true)).toEqual({
      step: 'failed',
      reason: 'fingerprint-mismatch',
    });
    // The invitation was cancelled.
    expect((await a.client.invitation(shown.invitationId)).ok).toBe(false);
  });

  it('makes every invitation look different, so two cannot be linked', async () => {
    const { a, flowA } = await people();
    const first = await flowA.invite();
    const second = await flowA.invite();
    if (first.step !== 'inviting' || second.step !== 'inviting') throw new Error('invite');
    const [one, two] = [invite(first.qrText), invite(second.qrText)];
    expect(one.commitment).not.toEqual(two.commitment);
    // Neither carries the fingerprint itself.
    for (const link of [one, two]) {
      expect(base64url(link.commitment)).not.toBe(base64url(a.fp));
      expect(first.link.includes(base64url(a.fp))).toBe(false);
    }
  });

  it('declining removes the invitation for both', async () => {
    const { b, flowA, flowB } = await people();
    const shown = await flowA.invite();
    if (shown.step !== 'inviting') throw new Error(shown.step);
    await flowB.redeem(invite(shown.qrText), true);
    await flowB.confirm('Alice');
    await flowA.poll();
    await flowB.cancel();
    expect(await flowA.poll()).toEqual({ step: 'failed', reason: 'declined' });
    expect(await b.pins.all()).toEqual([]);
  });
});

describe.skipIf(!SERVER)('re-adding a friend (docs/CRYPTOGRAPHY.md)', () => {
  it('keeps the pin, its verification and the settings when the keys are the same', async () => {
    const { a, b, flow } = await verifiedFriends();
    const closed = {
      shareMyLocation: false,
      allowViewingTheirLocation: true,
      shareOnlyWhileActive: true,
      locationPrecision: 'approximate' as const,
    };
    const before = (await pinOf(a, b))!;
    await a.pins.save({ ...before, permissions: closed, permissionsSynced: true });
    // The server lost the friendship (for example a server without a database restarted).
    expect((await b.client.remove(a.id)).ok).toBe(true);

    const [flowA, flowB] = [flow(a), flow(b)];
    const { invitee } = await reinvite(flowA, flowB);
    // A typed code verifies nothing, but these keys were verified before.
    expect(invitee).toMatchObject({ step: 'joined', verified: true, previousName: 'Alice' });
    await flowB.confirm('');
    const inviter = await flowA.poll();
    expect(inviter).toMatchObject({ step: 'joined', verified: true, previousName: 'Bob' });
    await flowA.confirm('');

    expect(await pinOf(a, b)).toMatchObject({
      name: 'Bob',
      verified: true,
      permissions: closed,
      permissionsSynced: false,
      signingKey: before.signingKey,
    });
    const friends = await a.client.friends();
    if (!friends.ok) throw new Error(friends.error);
    expect(reconcile(friends.value, await a.pins.all(), Date.now())[0]?.status).toBe('verified');
  });

  it('refuses a pinned friend whose keys changed, on both sides of the invitation', async () => {
    const { a, b, flowA, flowB } = await people();
    const impostor = await person();
    // Bob has "Alice" pinned with other keys than the ones the server now reports for her.
    const stale = {
      identityId: a.id,
      signingKey: base64url(impostor.pub.signingKey),
      encryptionKey: base64url(impostor.pub.encryptionKey),
      name: 'Alice',
      verified: true,
      addedAt: 0,
    };
    await b.pins.save(stale);
    const shown = await flowA.invite();
    if (shown.step !== 'inviting') throw new Error(shown.step);
    expect(await flowB.redeemCode(shown.code)).toEqual({ step: 'failed', reason: 'key-changed' });
    expect(await b.pins.all()).toEqual([stale]);
    expect((await a.client.invitation(shown.invitationId)).ok).toBe(false);

    // The inviter checks too: Alice has "Bob" pinned with other keys.
    await a.pins.save({ ...stale, identityId: b.id, name: 'Bob' });
    const again = await flowA.invite();
    if (again.step !== 'inviting') throw new Error(again.step);
    await b.pins.clear();
    await flowB.redeemCode(again.code);
    await flowB.confirm('Alice');
    expect(await flowA.poll()).toEqual({ step: 'failed', reason: 'key-changed' });
  });

  it('declining a re-added friend keeps the old pin', async () => {
    const { a, b, flow } = await verifiedFriends();
    const before = await pinOf(b, a);
    expect((await a.client.remove(b.id)).ok).toBe(true);
    const [flowA, flowB] = [flow(a), flow(b)];
    await reinvite(flowA, flowB);
    expect(await flowB.confirm('Someone else')).toMatchObject({ step: 'waiting' });
    await flowB.cancel();
    expect(await pinOf(b, a)).toEqual(before);
  });
});

describe.skipIf(!SERVER)('permissions against the real server', () => {
  it('stores per-friend permissions and the global switch', async () => {
    const { a, b, flowA, flowB } = await people();
    const shown = await flowA.invite();
    if (shown.step !== 'inviting') throw new Error(shown.step);
    await flowB.redeem(invite(shown.qrText), true);
    await flowB.confirm('Alice');
    await flowA.poll();
    await flowA.confirm('Bob');

    const permissions = {
      shareMyLocation: false,
      allowViewingTheirLocation: true,
      shareOnlyWhileActive: true,
      locationPrecision: 'approximate' as const,
    };
    expect((await a.client.setPermissions(b.id, permissions)).ok).toBe(true);
    const friends = await a.client.friends();
    if (!friends.ok) throw new Error(friends.error);
    expect(friends.value[0]?.permissions).toEqual(permissions);

    expect(await a.client.sharing()).toEqual({ ok: true, value: { active: true } });
    expect((await a.client.setSharing(false)).ok).toBe(true);
    expect(await a.client.sharing()).toEqual({ ok: true, value: { active: false } });
  });
});
