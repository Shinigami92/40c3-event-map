/**
 * Turns the headers the web build wrote (`apps/web/.output/security-headers.json`) into a
 * Caddyfile snippet, so that the production host sends exactly what the build decided
 * (docs/CRYPTOGRAPHY.md, "Strict headers"). Used by `deploy/web/Dockerfile`.
 *
 *   node scripts/caddy-headers.ts apps/web/.output/security-headers.json > security-headers.caddy
 */
import { readFile } from 'node:fs/promises';

export function caddyHeaders(headers: Record<string, string>): string {
  const lines = Object.entries(headers).map(([name, value]) => {
    if (!/^[A-Za-z0-9-]+$/.test(name)) throw new Error(`not a header name: ${name}`);
    if (/[\r\n]/.test(value)) throw new Error(`line break in header ${name}`);
    return `\t${name} "${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`;
  });
  return ['header {', ...lines, '}', ''].join('\n');
}

if (import.meta.main) {
  const file = process.argv[2];
  if (!file) {
    console.error('Usage: node scripts/caddy-headers.ts <security-headers.json>');
    process.exit(2);
  }
  process.stdout.write(caddyHeaders(JSON.parse(await readFile(file, 'utf8'))));
}
