import { describe, expect, it } from 'vitest';
import {
  formatCode,
  invitationLink,
  isValidCode,
  normalizeCode,
  parseLink,
  responseLink,
} from './invite-links.ts';

const fp = new Uint8Array(32).map((_, i) => i);
const token = 'A'.repeat(42) + 'Q';

describe('invite links', () => {
  it('round-trips invitations and responses through the fragment only', () => {
    const qr = invitationLink('https://events.example', token, fp);
    expect(qr.startsWith('https://events.example/#i=')).toBe(true);
    expect(parseLink(qr)).toEqual({ kind: 'invite', token, fingerprint: fp, code: null });
    const link = invitationLink('https://events.example', token, fp, 'ABCD1234');
    expect(parseLink(link)).toMatchObject({ code: 'ABCD1234' });
    const id = '3f2b8c1e-9d4a-4e6b-8a7c-1b2d3e4f5a6b';
    // Another origin's code still names this app's invitation: only the fragment is used.
    expect(parseLink(responseLink('https://elsewhere.example', id, fp))).toEqual({
      kind: 'response',
      invitationId: id,
      fingerprint: fp,
    });
  });

  it('rejects anything malformed', () => {
    for (const text of [
      'https://events.example/',
      'https://events.example/#i=abc.def',
      `#i=${token}`,
      `#i=${token}.${token}.lower123`,
      '#r=not-a-uuid.AAAA',
      `#x=${token}.${token}`,
      'hello',
    ]) {
      expect(parseLink(text), text).toBeNull();
    }
  });

  it('forgives how people type codes', () => {
    expect(normalizeCode(' ab0l-oi9z ')).toBe('AB01019Z');
    expect(isValidCode('AB01019Z')).toBe(true);
    expect(isValidCode('AB0101U9')).toBe(false);
    expect(isValidCode('AB0101')).toBe(false);
    expect(formatCode('AB01019Z')).toBe('AB01-019Z');
  });
});
