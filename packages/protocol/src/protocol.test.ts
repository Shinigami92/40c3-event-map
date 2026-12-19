import { describe, expect, it } from 'vitest';

import {
  parseLocationKeyCertificate,
  parseRevocations,
  parseServerMessage,
  type EncryptedLocationEnvelope,
  type EncryptedProfile,
  type LocationKeyCertificate,
} from './index.ts';

const A = '0b6c3f0e-5f7a-4c1e-9a43-0c5d3e6f7a81';
const B = '7d2e1a9b-3c4f-4e5d-8b6a-1f2e3d4c5b6a';

const envelope: EncryptedLocationEnvelope = {
  protocolVersion: 1,
  senderId: A,
  recipientId: B,
  sessionId: A,
  sequence: 3,
  timestamp: 1_798_000_000_000,
  retainUntil: null,
  keyId: B,
  ciphertext: 'c2VjcmV0',
};

const profile: EncryptedProfile = {
  profileVersion: 3,
  keyId: B,
  ciphertext: 'A'.repeat(368),
};

const certificate: LocationKeyCertificate = {
  keyId: B,
  notAfter: 1_798_046_800_000,
  publicKey: 'cHVibGlj',
  signature: 'c2ln',
};

describe('parseServerMessage', () => {
  it('accepts every message type', () => {
    const messages = [
      {
        type: 'welcome',
        protocolVersion: 1,
        identityId: A,
        heartbeatIntervalMs: 5000,
        presenceTtlMs: 15000,
      },
      { type: 'presence', identityId: A, online: true },
      { type: 'location', envelope, held: true },
      { type: 'sharingStopped', identityId: A },
      { type: 'locationKey', identityId: A, certificate },
      { type: 'profile', identityId: A, profile },
      { type: 'rejected', code: 'outOfOrder', sequence: 3 },
      { type: 'rejected', code: 'rateLimited', sequence: null },
    ];
    for (const message of messages) {
      expect(parseServerMessage(JSON.stringify(message))).toEqual(message);
    }
  });

  it('rejects malformed messages', () => {
    const bad: unknown[] = [
      'not json',
      [],
      { type: 'unknown' },
      { type: 'presence', identityId: 'not-a-uuid', online: true },
      { type: 'presence', identityId: A, online: true, name: 'Alice' },
      { type: 'rejected', code: 'toString', sequence: null },
      { type: 'location', envelope: { ...envelope, ciphertext: '{}' }, held: false },
      { type: 'location', envelope: { ...envelope, sequence: -1 }, held: false },
      { type: 'location', envelope, held: 'yes' },
      { type: 'location', envelope: { ...envelope, keyId: 'key' }, held: false },
      // The signature travels inside the ciphertext: an envelope with one outside is not
      // this protocol.
      { type: 'location', envelope: { ...envelope, signature: 'c2ln' }, held: false },
      { type: 'locationKey', identityId: A },
      { type: 'locationKey', identityId: 'someone', certificate },
      { type: 'locationKey', identityId: A, certificate, extra: 1 },
      { type: 'locationKey', identityId: A, certificate: { ...certificate, notAfter: '1' } },
      { type: 'profile', identityId: A },
      { type: 'profile', identityId: 'someone', profile },
      { type: 'profile', identityId: A, profile, name: 'Ada' },
      { type: 'profile', identityId: A, profile: { ...profile, profileVersion: '1' } },
      { type: 'profile', identityId: A, profile: { ...profile, profileVersion: -1 } },
      { type: 'profile', identityId: A, profile: { ...profile, keyId: 'key' } },
      // A profile has one length, so that nothing else travels as one.
      { type: 'profile', identityId: A, profile: { ...profile, ciphertext: 'A'.repeat(367) } },
      { type: 'profile', identityId: A, profile: { ...profile, ciphertext: 'A'.repeat(369) } },
      { type: 'profile', identityId: A, profile: { ...profile, ciphertext: '='.repeat(368) } },
      { type: 'profile', identityId: A, profile: { ...profile, name: 'Ada' } },
      // Session IDs come from the client; a welcome that hands one out is not the protocol.
      {
        type: 'welcome',
        protocolVersion: 1,
        identityId: A,
        sessionId: B,
        heartbeatIntervalMs: 5000,
        presenceTtlMs: 15000,
      },
      {
        type: 'welcome',
        protocolVersion: 2,
        identityId: A,
        heartbeatIntervalMs: 5000,
        presenceTtlMs: 15000,
      },
    ];
    for (const message of bad) {
      const text = typeof message === 'string' ? message : JSON.stringify(message);
      expect(parseServerMessage(text)).toBeNull();
    }
  });
});

describe('parseLocationKeyCertificate', () => {
  it('accepts a certificate and nothing else', () => {
    expect(parseLocationKeyCertificate(certificate)).toEqual(certificate);
    const bad: unknown[] = [
      null,
      'certificate',
      [certificate],
      { ...certificate, keyId: 'key' },
      { ...certificate, notAfter: -1 },
      { ...certificate, notAfter: 1.5 },
      { ...certificate, publicKey: 'not base64url!' },
      { ...certificate, signature: 7 },
      { ...certificate, identityId: A },
      { keyId: B, notAfter: 1, publicKey: 'cHVibGlj' },
    ];
    for (const value of bad) expect(parseLocationKeyCertificate(value)).toBeNull();
  });
});

describe('parseRevocations', () => {
  it('accepts a list of notices and nothing else', () => {
    const notice = { identityId: A, signature: 'A'.repeat(86) };
    expect(parseRevocations({ revoked: [] })).toEqual([]);
    expect(parseRevocations({ revoked: [notice, { ...notice, identityId: B }] })).toEqual([
      notice,
      { ...notice, identityId: B },
    ]);
    const bad: unknown[] = [
      null,
      [],
      [notice],
      {},
      { revoked: notice },
      { revoked: [notice], more: true },
      { revoked: [null] },
      { revoked: [{ ...notice, identityId: 'someone' }] },
      { revoked: [{ ...notice, signature: 'A'.repeat(85) }] },
      { revoked: [{ ...notice, signature: 'A'.repeat(87) }] },
      { revoked: [{ ...notice, signature: `${'A'.repeat(85)}=` }] },
      { revoked: [{ ...notice, signature: 7 }] },
      { revoked: [{ ...notice, reason: 'lost' }] },
      { revoked: [{ identityId: A }] },
      // One bad entry spoils the answer: nothing of it is believed.
      { revoked: [notice, { identityId: B }] },
    ];
    for (const value of bad) expect(parseRevocations(value), JSON.stringify(value)).toBeNull();
  });
});
