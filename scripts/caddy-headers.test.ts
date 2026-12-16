import { describe, expect, it } from 'vitest';
import { caddyHeaders } from './caddy-headers.ts';

describe('caddyHeaders', () => {
  it('writes one header line per header, quoted', () => {
    expect(
      caddyHeaders({
        'Content-Security-Policy': "default-src 'none'",
        'X-Content-Type-Options': 'nosniff',
      }),
    ).toBe(
      'header {\n\tContent-Security-Policy "default-src \'none\'"\n\tX-Content-Type-Options "nosniff"\n}\n',
    );
  });

  it('escapes quotes and refuses what would break the Caddyfile', () => {
    expect(caddyHeaders({ A: 'say "hi"' })).toContain('A "say \\"hi\\""');
    expect(() => caddyHeaders({ 'A B': 'x' })).toThrow();
    expect(() => caddyHeaders({ A: 'x\nimport evil' })).toThrow();
  });
});
