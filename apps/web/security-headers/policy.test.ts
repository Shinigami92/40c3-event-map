import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  contentSecurityPolicy,
  inlineScriptHashes,
  securityHeaders,
  withMetaPolicy,
} from './policy.ts';

const hash = (body: string) =>
  `'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`;

const page = [
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>x</title>',
  '<script type="module" src="/_nuxt/entry.js" crossorigin></script>',
  '</head><body><div id="__nuxt"></div>',
  '<script>window.__NUXT__={};</script>',
  '<script type="importmap">{"imports":{}}</script>',
  '<script type="application/json" id="__NUXT_DATA__">[1]</script>',
  '</body></html>',
].join('');

describe('inlineScriptHashes', () => {
  it('hashes the inline scripts the browser runs, not external or data scripts', () => {
    expect(inlineScriptHashes(page)).toEqual([hash('window.__NUXT__={};'), hash('{"imports":{}}')]);
  });
});

describe('contentSecurityPolicy', () => {
  it('allows only the app itself and the hashed inline scripts', () => {
    const policy = contentSecurityPolicy(["'sha256-a'", "'sha256-a'"]);
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self' 'sha256-a';");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("require-trusted-types-for 'script'");
    expect(policy).not.toMatch(/unsafe-inline|unsafe-eval|\*/);
  });

  it('leaves out frame-ancestors in a meta tag, where browsers ignore it', () => {
    expect(contentSecurityPolicy([], true)).not.toContain('frame-ancestors');
  });
});

describe('securityHeaders', () => {
  it('lists the headers of docs/CRYPTOGRAPHY.md', () => {
    expect(Object.keys(securityHeaders([])).sort()).toEqual([
      'Content-Security-Policy',
      'Cross-Origin-Opener-Policy',
      'Permissions-Policy',
      'Referrer-Policy',
      'Strict-Transport-Security',
      'X-Content-Type-Options',
    ]);
  });
});

describe('withMetaPolicy', () => {
  it('puts the policy before every script', () => {
    const html = withMetaPolicy(page, "default-src 'none'");
    const meta = html.indexOf('http-equiv="Content-Security-Policy"');
    expect(meta).toBeGreaterThan(html.indexOf('<meta charset'));
    expect(meta).toBeLessThan(html.indexOf('<script'));
  });

  it('refuses a page that has a policy already', () => {
    expect(() => withMetaPolicy(withMetaPolicy(page, 'a'), 'b')).toThrow();
  });
});
