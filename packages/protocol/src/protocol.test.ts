import { describe, expect, it } from 'vitest';

import { parseServerMessage, type EncryptedLocationEnvelope } from './index.ts';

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
  ciphertext: 'c2VjcmV0',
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
