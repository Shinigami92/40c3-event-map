/**
 * Production smoke test (SPEC.md §8.7, §19): synthetic identities sign up, become friends,
 * exchange end-to-end encrypted envelopes through the relay, and are deleted again. One of
 * them is revoked instead, which leaves one small record on the server (a hash and a
 * signature) until all data is deleted.
 *
 *   pnpm smoke https://map.example.org
 *   pnpm smoke http://localhost:3040 --api http://127.0.0.1:8080
 *
 * It needs no development features: it uses the same API and the same encryption code as
 * the app. The envelopes are sealed and opened as the app does it, but what they carry is
 * no place at all (`SYNTHETIC_FIX`). Exit code 0 when every check passed.
 */
import { parseArgs } from 'node:util';
import type { FriendPermissions, ServerMessage } from '@event-map/protocol';
import { nodeSocket, SYNTHETIC_FIX, SyntheticPerson } from './client.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    api: { type: 'string' },
    origin: { type: 'string' },
    'skip-static': { type: 'boolean', default: false },
    timeout: { type: 'string', default: '10000' },
  },
});
const appUrl = positionals[0];
if (!appUrl) {
  console.error(
    'usage: pnpm smoke <app URL> [--api <API URL>] [--origin <origin>] [--skip-static]',
  );
  process.exit(2);
}
const app = new URL(appUrl);
const origin = values.origin ?? app.origin;
const apiUrl = (values.api ?? new URL('/api', app).href).replace(/\/$/, '');
const TIMEOUT = Number(values.timeout);

let failed = 0;
async function check(name: string, run: () => Promise<string | void>): Promise<boolean> {
  const started = performance.now();
  try {
    const note = await run();
    const ms = Math.round(performance.now() - started);
    console.log(`✓ ${name} (${ms} ms)${note ? `: ${note}` : ''}`);
    return true;
  } catch (error) {
    failed++;
    console.log(`✗ ${name}: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

const is =
  <K extends ServerMessage['type']>(type: K) =>
  (message: ServerMessage): message is Extract<ServerMessage, { type: K }> =>
    message.type === type;

type LocationMessage = Extract<ServerMessage, { type: 'location' }>;
/** A delivered envelope with this ciphertext. */
const carries =
  (ciphertext: string, held?: boolean) =>
  (message: ServerMessage): message is LocationMessage =>
    message.type === 'location' &&
    message.envelope.ciphertext === ciphertext &&
    (held === undefined || message.held === held);

console.log(`App ${app.href}, API ${apiUrl}, origin ${origin}\n`);

// ------------------------------------------------------------------ static app and health

if (!values['skip-static']) {
  await check('app page with security headers', async () => {
    const response = await fetch(app);
    expect(response.ok, `HTTP ${response.status}`);
    const headers = response.headers;
    const missing = ['content-security-policy', 'x-content-type-options', 'referrer-policy'].filter(
      (name) => !headers.has(name),
    );
    if (app.protocol === 'https:' && !headers.has('strict-transport-security')) {
      missing.push('strict-transport-security');
    }
    expect(missing.length === 0, `missing ${missing.join(', ')}`);
  });
  await check('web app manifest', async () => {
    const response = await fetch(new URL('/manifest.webmanifest', app));
    expect(response.ok, `HTTP ${response.status}`);
  });
}

await check('API health', async () => {
  const response = await fetch(`${apiUrl}/health`);
  expect(response.ok, `HTTP ${response.status}`);
  const body = (await response.json()) as { status?: string };
  expect(body.status === 'ok', JSON.stringify(body));
});
await check('API ready (database reachable)', async () => {
  const response = await fetch(`${apiUrl}/ready`);
  expect(response.ok, `HTTP ${response.status}: ${await response.text()}`);
});
await check('refuses a request without the CSRF header', async () => {
  const response = await fetch(`${apiUrl}/auth/challenge`, {
    method: 'POST',
    headers: { origin },
  });
  expect(response.status === 403, `expected 403, got ${response.status}`);
});
await check('refuses a WebSocket from another origin', async () => {
  const closed = await new Promise<boolean>((resolve) => {
    const socket = nodeSocket(`${apiUrl.replace(/^http/, 'ws')}/ws`, 'https://evil.example');
    socket.onopen = () => resolve(false);
    socket.onclose = () => resolve(true);
    socket.onerror = () => {};
    setTimeout(() => resolve(false), TIMEOUT);
  });
  expect(closed, 'the connection was accepted');
});

// ------------------------------------------------------------------ synthetic identities

const people: SyntheticPerson[] = [];
try {
  const ok = await check('register three synthetic identities', async () => {
    for (let i = 0; i < 3; i++) people.push(await SyntheticPerson.register({ apiUrl, origin }));
  });
  if (!ok) throw new Error('stop');
  const [alice, bob, carol] = people as [SyntheticPerson, SyntheticPerson, SyntheticPerson];

  await check('session cookie signs in', async () => {
    expect((await alice.auth.session()) === alice.id, 'no session');
  });

  const friends = await check('friendship by QR codes, verified on both sides', async () => {
    await alice.befriend(bob);
    const list = await alice.friends.friends();
    expect(list.ok, `friend list: ${list.ok ? '' : list.error}`);
    const entry = list.value.find((f) => f.identity.identityId === bob.id);
    expect(entry?.verifiedByMe && entry.verifiedByThem, 'not verified on both sides');
  });
  if (!friends) throw new Error('stop');

  await check('WebSocket sessions', async () => {
    for (const person of people) person.connect();
    for (const person of people) {
      expect(await person.inbox.waitFor(is('welcome'), TIMEOUT), 'no welcome');
    }
  });

  await check('presence reaches the friend', async () => {
    const online = await bob.inbox.waitFor(
      (m) => m.type === 'presence' && m.identityId === alice.id && m.online,
      TIMEOUT,
    );
    expect(online, 'Bob did not see Alice online');
  });

  const keys = await check(
    'location keys reach the verified friend, checked against the pin',
    async () => {
      const since = alice.inbox.messages.length;
      for (const person of people) await person.uploadLocationKey();
      const notice = await alice.inbox.waitFor(
        (m) => m.type === 'locationKey' && m.identityId === bob.id,
        TIMEOUT,
        since,
      );
      expect(notice, "Alice was not told of Bob's key");
      for (const person of [alice, bob]) {
        const other = person === alice ? bob : alice;
        const usable = await person.loadFriendKeys();
        expect(usable.length === 1 && usable[0] === other.id, `usable keys: ${usable.length}`);
      }
      expect((await carol.loadFriendKeys()).length === 0, 'Carol, who is no friend, got a key');
    },
  );
  if (!keys) throw new Error('stop');

  let sent = '';
  await check(
    'an encrypted position reaches the friend, who opens it; nobody else gets it',
    async () => {
      const toBob = await alice.seal(bob.id, 60_000);
      // Readdressed to someone who is no friend: the server must not pass it on.
      const toCarol = { ...toBob, recipientId: carol.id };
      sent = toBob.ciphertext;
      const since = carol.inbox.messages.length;
      expect(alice.relay!.send({ type: 'location', envelopes: [toBob, toCarol] }), 'not connected');
      const got = await bob.inbox.waitFor(carries(sent), TIMEOUT);
      expect(got, 'Bob received nothing');
      expect(!got.held, 'arrived as held');
      const opened = await bob.open(got.envelope);
      expect(opened.ok, `Bob could not open it: ${opened.ok ? '' : opened.problem}`);
      expect(
        opened.senderId === alice.id &&
          opened.payload.xMm === SYNTHETIC_FIX.xMm &&
          opened.payload.accuracyCentimetres === SYNTHETIC_FIX.accuracyCentimetres &&
          opened.payload.outdated,
        'the payload is not what Alice sealed',
      );
      const again = await bob.open(got.envelope);
      expect(!again.ok && again.problem === 'replayed', 'the same envelope was accepted twice');
      const changed = await bob.open({
        ...(await alice.seal(bob.id, null)),
        retainUntil: Date.now(),
      });
      expect(!changed.ok && changed.problem === 'decrypt', 'a changed header was accepted');
      const stray = await carol.inbox.waitFor((m) => m.type === 'location', 2_000, since);
      expect(!stray, 'Carol, who is no friend, received an envelope');
      const rejected = alice.inbox.messages.filter((m) => m.type === 'rejected');
      // The one readdressed to Carol, and nothing else.
      expect(rejected.length <= 1, `rejected: ${JSON.stringify(rejected)}`);
    },
  );

  await check('a reconnect gets the held last known position, which still opens', async () => {
    bob.disconnect();
    await bob.restart();
    const since = bob.inbox.messages.length;
    bob.connect();
    const held = await bob.inbox.waitFor(carries(sent, true), TIMEOUT, since);
    expect(held, 'no held position after reconnecting');
    const opened = await bob.open(held.envelope);
    expect(opened.ok, `Bob could not open it: ${opened.ok ? '' : opened.problem}`);
  });

  await check(
    'an encrypted profile reaches the verified friend, who opens it; nobody else gets it',
    async () => {
      const own = { version: 1, name: 'Synthetic client', avatar: 1 };
      const profile = await alice.sealProfile(bob.id, own);
      const since = [bob, carol].map((person) => person.inbox.messages.length);
      // The second is addressed to someone who is no friend: the server must not keep it.
      const put = await alice.friends.putProfiles([
        { recipientId: bob.id, profile },
        { recipientId: carol.id, profile },
      ]);
      expect(put.ok, `profiles: ${put.ok ? '' : put.error}`);
      const got = await bob.inbox.waitFor(
        (m) => m.type === 'profile' && m.identityId === alice.id,
        TIMEOUT,
        since[0],
      );
      expect(got?.type === 'profile', 'Bob was not sent the profile');
      expect(!JSON.stringify(got).includes(own.name), 'the name is readable on the way');
      const opened = await bob.openProfile(alice.id, got.profile);
      expect(opened.ok, `Bob could not open it: ${opened.ok ? '' : opened.problem}`);
      expect(
        opened.profile.name === own.name && opened.profile.avatar === 1,
        'the profile is not what Alice sealed',
      );
      const changed = await bob.openProfile(alice.id, { ...got.profile, profileVersion: 2 });
      expect(!changed.ok && changed.problem === 'decrypt', 'a changed version was accepted');
      // The friend list hands it out too, and tells Alice which version her friend has.
      const [bobs, alices] = [await bob.friends.friends(), await alice.friends.friends()];
      expect(bobs.ok && alices.ok, 'friend list');
      const fromAlice = bobs.value.find((f) => f.identity.identityId === alice.id);
      expect(fromAlice?.profile?.ciphertext === profile.ciphertext, 'not in the friend list');
      const forBob = alices.value.find((f) => f.identity.identityId === bob.id);
      expect(forBob?.myProfileVersion === 1, `myProfileVersion: ${forBob?.myProfileVersion}`);
      const stray = await carol.inbox.waitFor((m) => m.type === 'profile', 2_000, since[1]);
      expect(!stray, 'Carol, who is no friend, received a profile');
    },
  );

  await check('revoking sharing stops delivery at once', async () => {
    const closed: FriendPermissions = {
      shareMyLocation: false,
      allowViewingTheirLocation: true,
      shareOnlyWhileActive: false,
      locationPrecision: 'precise',
    };
    const since = bob.inbox.messages.length;
    const result = await alice.friends.setPermissions(bob.id, closed);
    expect(result.ok, `permissions: ${result.ok ? '' : result.error}`);
    const stopped = await bob.inbox.waitFor(
      (m) => m.type === 'sharingStopped' && m.identityId === alice.id,
      TIMEOUT,
      since,
    );
    expect(stopped, 'Bob was not told');
    // Alice's device would send him nothing now; the server must enforce it on its own.
    const after = await alice.seal(bob.id, null);
    alice.relay!.send({ type: 'location', envelopes: [after] });
    const leaked = await bob.inbox.waitFor(carries(after.ciphertext), 2_000, since);
    expect(!leaked, 'delivered after revoking');
  });

  await check(
    'a revoked identity is gone for good, and its friend can check that it was revoked',
    async () => {
      expect((await alice.revokedFriends()).length === 0, 'a friend counted as revoked before');
      expect(await bob.revoke(), 'the server refused the revocation certificate');
      const proven = await alice.revokedFriends();
      expect(proven.length === 1 && proven[0] === bob.id, `proven revoked: ${proven.length}`);
      expect((await carol.revokedFriends()).length === 0, 'Carol, who is no friend, was told');
      const again = await bob.registerAgain();
      expect(again === 'revoked', `registering the revoked identity again: ${again}`);
    },
  );
} catch (error) {
  if (!(error instanceof Error && error.message === 'stop')) throw error;
} finally {
  await check('delete the synthetic identities', async () => {
    const results = await Promise.all(people.map((person) => person.delete()));
    const left = results.filter((ok) => !ok).length;
    expect(left === 0, `${left} could not be deleted; they expire after the inactivity limit`);
    return `${results.length} gone, deleted or revoked`;
  });
}

console.log(failed ? `\n${failed} check(s) failed` : '\nAll checks passed');
process.exit(failed ? 1 : 0);
