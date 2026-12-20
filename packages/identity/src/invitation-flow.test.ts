import {
  base64url,
  encodePublicIdentity,
  fingerprint,
  generateIdentity,
  invitationCommitment,
  publicIdentity,
  responseCommitment,
  type PublicIdentity,
} from '@event-map/crypto';
import type { InvitationState, PublicIdentityBundle } from '@event-map/protocol';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ApiResult, FriendsApi } from './friends-client.ts';
import { InvitationFlow } from './friendship.ts';
import { parseLink, responseLink, type ScannedLink } from './invite-links.ts';
import { MemoryPinStore } from './store.ts';

/*
 * The invitation flow against a server that answers what each test makes it answer: the
 * malicious-server cases of the review of 2026-12-19 (C1–C4, C6) without a running server.
 * The flow between two clients and the real server is in invitation.e2e.test.ts.
 */
const ORIGIN = 'https://map.example';
const MINE = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

const ok = <T>(value: T): ApiResult<T> => ({ ok: true, value });

class FakeServer implements FriendsApi {
  calls: string[] = [];
  /** What redeeming and looking up the invitation return. */
  view: InvitationState | null = null;
  completeOnConfirm = false;
  async createInvitation() {
    this.calls.push('create');
    return ok({ invitationId: MINE, code: 'ABCDEFGH', expiresInMs: 300_000 });
  }
  async redeem() {
    this.calls.push('redeem');
    return ok(this.view!);
  }
  async invitation(id: string) {
    this.calls.push(`get ${id}`);
    return ok(this.view!);
  }
  /** Set by a test: `confirm` waits for it, as for a server that does not answer. */
  stalled: Promise<ApiResult<InvitationState>> | null = null;
  async confirm(id: string, keyVerified: boolean) {
    this.calls.push(`confirm ${id} ${keyVerified}`);
    if (this.stalled) return this.stalled;
    return ok({ ...this.view!, confirmedByMe: true, completed: this.completeOnConfirm });
  }
  async cancel(id: string) {
    this.calls.push(`cancel ${id}`);
    return ok(undefined);
  }
  async friends() {
    return ok([]);
  }
  async verify(id: string) {
    this.calls.push(`verify ${id}`);
    return ok(undefined);
  }
}

const view = (invitationId: string, peer: PublicIdentityBundle | null): InvitationState => ({
  invitationId,
  inviter: false,
  peer,
  confirmedByMe: false,
  confirmedByPeer: false,
  completed: false,
  expiresInMs: 300_000,
});

const someone = async () => publicIdentity(await generateIdentity());

let me: PublicIdentity;
let friend: PublicIdentity;
let server: FakeServer;
let pins: MemoryPinStore;
let flow: InvitationFlow;

beforeEach(async () => {
  [me, friend] = await Promise.all([someone(), someone()]);
  server = new FakeServer();
  pins = new MemoryPinStore();
  flow = new InvitationFlow({
    client: server,
    pins,
    me: { identity: me, fingerprint: await fingerprint(me) },
    origin: ORIGIN,
  });
});

const response = async (invitationId: string, identity: PublicIdentity) =>
  parseLink(responseLink(ORIGIN, invitationId, await responseCommitment(invitationId, identity)))!;

/** The inviter's flow, with `peer` as the server's redeemer. */
async function inviterJoined(peer: PublicIdentityBundle) {
  await flow.invite();
  server.view = { ...view(MINE, peer), inviter: true };
  return flow.poll();
}

describe('InvitationFlow against a malicious server', () => {
  it('lets only the inviter verify by a response code (C1)', async () => {
    // The invitee typed a short code; the server substitutes its own keys for the inviter's
    // and makes a response code for them, which it can.
    const substituted = await someone();
    server.view = view(OTHER, encodePublicIdentity(substituted));
    expect((await flow.redeemCode('ABCDEFGH')).step).toBe('joined');
    const state = await flow.scanResponse(await response(OTHER, substituted));
    expect(state).toMatchObject({ step: 'joined', role: 'invitee', verified: false });
    await flow.confirm('Alice');
    expect(server.calls).toContain(`confirm ${OTHER} false`);
    expect((await pins.all())[0]).toMatchObject({
      identityId: substituted.identityId,
      verified: false,
    });
  });

  it('verifies the inviter by the response code of its own invitation only (C2)', async () => {
    await flow.invite();
    // The server answers about another invitation, whose response code the friend made.
    server.view = { ...view(OTHER, encodePublicIdentity(friend)), inviter: true };
    expect(await flow.poll()).toEqual({ step: 'failed', reason: 'invalid' });
    expect(server.calls).toContain(`cancel ${MINE}`);
    expect(await pins.all()).toEqual([]);
  });

  it('fails without throwing on a malformed ID (C3)', async () => {
    server.view = view(OTHER, { ...encodePublicIdentity(friend), identityId: 'not-a-uuid' });
    expect(await flow.redeemCode('ABCDEFGH')).toEqual({ step: 'failed', reason: 'invalid' });
    server.view = view('not-a-uuid', encodePublicIdentity(friend));
    expect(await flow.redeemCode('ABCDEFGH')).toEqual({ step: 'failed', reason: 'invalid' });
    expect(await inviterJoined({ ...encodePublicIdentity(friend), identityId: 'NOPE' })).toEqual({
      step: 'failed',
      reason: 'invalid',
    });
    expect(await pins.all()).toEqual([]);
  });

  it('refuses keys that cannot be used (C4)', async () => {
    const bundle = encodePublicIdentity(friend);
    const zero = base64url(new Uint8Array(32));
    // y = 2 is not on the Ed25519 curve; an all-zero X25519 key gives an all-zero secret.
    const offCurve = base64url(Uint8Array.from({ length: 32 }, (_, i) => (i ? 0 : 2)));
    for (const peer of [
      { ...bundle, encryptionKey: zero },
      { ...bundle, signingKey: offCurve },
    ]) {
      server.view = view(OTHER, peer);
      expect(await flow.redeemCode('ABCDEFGH')).toEqual({ step: 'failed', reason: 'invalid' });
    }
    expect(await pins.all()).toEqual([]);
  });

  it('refuses the user as their own friend (C6)', async () => {
    server.view = view(OTHER, encodePublicIdentity(me));
    expect(await flow.redeemCode('ABCDEFGH')).toEqual({ step: 'failed', reason: 'invalid' });
    expect(await pins.all()).toEqual([]);
  });

  it('refuses a substituted bundle on a scanned code', async () => {
    const token = crypto.getRandomValues(new Uint8Array(32));
    const link = {
      kind: 'invite',
      token: base64url(token),
      commitment: await invitationCommitment(token, friend),
      code: null,
    } satisfies ScannedLink;
    server.view = view(OTHER, encodePublicIdentity(await someone()));
    expect(await flow.redeem(link, true)).toEqual({
      step: 'failed',
      reason: 'fingerprint-mismatch',
    });
    expect(await pins.all()).toEqual([]);
  });
});

describe('InvitationFlow, the inviter scanning the response code', () => {
  it('verifies before confirming', async () => {
    await inviterJoined(encodePublicIdentity(friend));
    expect(await flow.scanResponse(await response(OTHER, friend))).toEqual({
      step: 'failed',
      reason: 'wrong-response',
    });
    await inviterJoined(encodePublicIdentity(friend));
    expect(await flow.scanResponse(await response(MINE, await someone()))).toEqual({
      step: 'failed',
      reason: 'fingerprint-mismatch',
    });
    await inviterJoined(encodePublicIdentity(friend));
    expect(await flow.scanResponse(await response(MINE, friend))).toMatchObject({
      step: 'joined',
      verified: true,
    });
    await flow.confirm('Bob');
    expect(server.calls).toContain(`confirm ${MINE} true`);
    expect((await pins.all())[0]?.verified).toBe(true);
  });

  it('stores a scan after confirming too (C6)', async () => {
    await inviterJoined(encodePublicIdentity(friend));
    expect(await flow.confirm('Bob')).toMatchObject({ step: 'waiting', verified: false });
    expect((await pins.all())[0]?.verified).toBe(false);
    server.completeOnConfirm = true;
    expect(await flow.scanResponse(await response(MINE, friend))).toMatchObject({
      step: 'waiting',
      verified: true,
    });
    expect((await pins.all())[0]?.verified).toBe(true);
    expect(server.calls.slice(-2)).toEqual([`confirm ${MINE} true`, `verify ${friend.identityId}`]);
  });
});

describe('InvitationFlow, one action at a time (C6)', () => {
  /** Lets everything that can run without the server run. */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

  it('makes a second action wait for a confirmation the server has not answered', async () => {
    server.view = view(OTHER, encodePublicIdentity(friend));
    expect((await flow.redeemCode('ABCDEFGH')).step).toBe('joined');
    let answer!: (result: ApiResult<InvitationState>) => void;
    server.stalled = new Promise((resolve) => (answer = resolve));
    const confirming = flow.confirm('Bob');
    await settle();
    // The pin is written, the server has not answered. The user taps again.
    expect(await pins.all()).toHaveLength(1);
    const again = flow.redeemCode('ABCDEFGH');
    await settle();
    expect(server.calls.filter((call) => call === 'redeem')).toHaveLength(1);
    // The confirmation fails: its pin goes, as there was none before. Joining again during
    // the wait would have taken that pin for an earlier one, and kept it.
    answer({ ok: false, error: 'unreachable' });
    expect((await confirming).step).toBe('failed');
    expect((await again).step).toBe('joined');
    expect(await pins.all()).toEqual([]);
  });

  it('lets an action use another one without waiting for itself', async () => {
    // Scanning the response before the app has asked the server who joined: the scan asks.
    await flow.invite();
    server.view = { ...view(MINE, encodePublicIdentity(friend)), inviter: true };
    expect(await flow.scanResponse(await response(MINE, friend))).toMatchObject({
      step: 'joined',
      verified: true,
    });
    // A new invitation while one is open withdraws the open one first.
    expect((await flow.invite()).step).toBe('inviting');
    expect(server.calls).toContain(`cancel ${MINE}`);
  });

  it('runs every action through the queue it was given', async () => {
    const ran: number[] = [];
    let running = 0;
    const queued = new InvitationFlow({
      client: server,
      pins,
      me: { identity: me, fingerprint: await fingerprint(me) },
      origin: ORIGIN,
      serial: async (task) => {
        ran.push(++running);
        try {
          return await task();
        } finally {
          running--;
        }
      },
    });
    await queued.invite();
    server.view = { ...view(MINE, encodePublicIdentity(friend)), inviter: true };
    await queued.poll();
    await queued.scanResponse(await response(MINE, friend));
    await queued.confirm('Bob');
    await queued.cancel();
    server.view = view(OTHER, encodePublicIdentity(friend));
    await queued.redeemCode('ABCDEFGH');
    const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
    await queued.redeem(
      { kind: 'invite', token, commitment: new Uint8Array(32), code: null },
      false,
    );
    // Seven actions, each through the queue once, none from inside another.
    expect(ran).toEqual([1, 1, 1, 1, 1, 1, 1]);
  });
});

describe('an invitation from a revoked friend', () => {
  it('is refused for good, also with the keys that were pinned', async () => {
    const bundle = encodePublicIdentity(friend);
    const revoked = {
      identityId: friend.identityId,
      signingKey: bundle.signingKey,
      encryptionKey: bundle.encryptionKey,
      name: 'Ada',
      verified: true,
      addedAt: 0,
      revoked: true,
    };
    for (const pin of [revoked, { ...revoked, name: '', verified: false, hidden: true }]) {
      await pins.save(pin);
      server.calls = [];
      expect(await inviterJoined(bundle)).toEqual({ step: 'failed', reason: 'revoked' });
      expect(server.calls).toContain(`cancel ${MINE}`);
      expect(server.calls.some((call) => call.startsWith('confirm'))).toBe(false);
      expect(await pins.all()).toEqual([pin]);
    }
    // The same friend without the mark is taken back with the pin.
    await pins.save({ ...revoked, revoked: false });
    expect((await inviterJoined(bundle)).step).toBe('joined');
  });

  const pinnedFriend = () => {
    const bundle = encodePublicIdentity(friend);
    return {
      bundle,
      pin: {
        identityId: friend.identityId,
        signingKey: bundle.signingKey,
        encryptionKey: bundle.encryptionKey,
        name: 'Ada',
        verified: true,
        addedAt: 0,
      },
    };
  };

  it('keeps a mark that came between joining and confirming (C9)', async () => {
    const { bundle, pin } = pinnedFriend();
    await pins.save(pin);
    expect((await inviterJoined(bundle)).step).toBe('joined');
    // The revocation notice is checked while the user looks at the dialog.
    await pins.save({ ...pin, revoked: true });
    server.calls = [];
    expect(await flow.confirm('Ada')).toEqual({ step: 'failed', reason: 'revoked' });
    expect(server.calls).toEqual([`cancel ${MINE}`]);
    expect(await pins.all()).toEqual([{ ...pin, revoked: true }]);
  });

  it('keeps a mark that came while waiting for the friend (C9)', async () => {
    const { bundle, pin } = pinnedFriend();
    await pins.save(pin);
    await inviterJoined(bundle);
    expect((await flow.confirm('Ada')).step).toBe('waiting');
    const marked = { ...(await pins.all())[0]!, revoked: true };
    await pins.save(marked);
    // Withdrawing would put back the pin from before the invitation, without the mark.
    await flow.cancel();
    expect(await pins.all()).toEqual([marked]);
  });
});
