import { createHash } from 'node:crypto';

/*
 * The security headers of the static app (docs/CRYPTOGRAPHY.md, "Code delivery"; SPEC.md
 * §15, "Network security"). Any script that runs on the app's origin can read the keys, so
 * the policy allows only the app's own files and the one inline script Nuxt writes (the
 * runtime config, allowed by its hash, which changes with every build).
 */

/** Script types the browser runs, so that the policy must allow them. */
const EXECUTABLE = new Set([
  '',
  'module',
  'text/javascript',
  'application/javascript',
  'importmap',
]);

const SCRIPT = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;

function attribute(attributes: string, name: string): string | null {
  const match = attributes.match(
    new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i'),
  );
  if (match) return match[1] ?? match[2] ?? match[3] ?? '';
  return new RegExp(`\\b${name}\\b`, 'i').test(attributes) ? '' : null;
}

/** CSP hashes (`'sha256-…'`) of the inline scripts in an HTML page. */
export function inlineScriptHashes(html: string): string[] {
  const hashes: string[] = [];
  for (const [, attributes = '', body = ''] of html.matchAll(SCRIPT)) {
    if (attribute(attributes, 'src') !== null) continue;
    const type = (attribute(attributes, 'type') ?? '').trim().toLowerCase();
    if (!EXECUTABLE.has(type)) continue;
    hashes.push(`'sha256-${createHash('sha256').update(body, 'utf8').digest('base64')}'`);
  }
  return hashes;
}

/**
 * The Content Security Policy. `meta`: for a `<meta http-equiv>` tag, where browsers ignore
 * `frame-ancestors` (and warn about it).
 */
export function contentSecurityPolicy(scriptHashes: readonly string[], meta = false): string {
  const directives = [
    "default-src 'none'",
    ['script-src', "'self'", ...new Set(scriptHashes)].join(' '),
    "style-src 'self'",
    "img-src 'self' data: blob:",
    // `'self'` covers the WebSocket to the same host (wss:) as well.
    "connect-src 'self'",
    "worker-src 'self'",
    "manifest-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    ...(meta ? [] : ["frame-ancestors 'none'"]),
    "require-trusted-types-for 'script'",
    // The only Trusted Types policies: Vue's, for its compiled templates, and the app's own,
    // which lets through the service worker URL and nothing else.
    'trusted-types vue event-map',
  ];
  return directives.join('; ');
}

/**
 * Powerful features the app does not use are switched off; the camera (QR codes), the
 * motion sensors (compass, step counting) and the location ("Use my location") only for
 * the app itself.
 */
export const PERMISSIONS_POLICY = [
  'accelerometer=(self)',
  'camera=(self)',
  'gyroscope=(self)',
  'magnetometer=(self)',
  'geolocation=(self)',
  'microphone=()',
  'payment=()',
  'usb=()',
  'display-capture=()',
].join(', ');

/** Every header the host must send with every response of the static app. */
export function securityHeaders(scriptHashes: readonly string[]): Record<string, string> {
  return {
    'Content-Security-Policy': contentSecurityPolicy(scriptHashes),
    'Strict-Transport-Security': 'max-age=63072000; includeSubDomains; preload',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Permissions-Policy': PERMISSIONS_POLICY,
  };
}

/**
 * Puts the policy into the page itself, right after `<meta charset>`, so that it holds on a
 * host that forgets the header and for pages the service worker serves from its cache.
 */
export function withMetaPolicy(html: string, policy: string): string {
  if (html.includes('http-equiv="Content-Security-Policy"')) {
    throw new Error('The page already has a Content-Security-Policy meta tag.');
  }
  const charset = html.match(/<meta\s+charset=[^>]*>/i);
  if (!charset || charset.index === undefined) {
    throw new Error('No <meta charset> to put the policy after.');
  }
  const tag = `<meta http-equiv="Content-Security-Policy" content="${policy.replaceAll('"', '&quot;')}">`;
  const at = charset.index + charset[0].length;
  return html.slice(0, at) + tag + html.slice(at);
}
