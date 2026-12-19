import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkRelease } from './check-release.ts';

async function build(files: Record<string, string>) {
  const root = await mkdtemp(join(tmpdir(), 'check-release-'));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

describe('checkRelease', () => {
  it('passes production builds', async () => {
    const web = await build({
      'index.html': '<html>',
      '_nuxt/app.js': 'fetch("/api/auth/session")',
    });
    const server = join(await build({ server: 'GET /auth/session\0/ws' }), 'server');
    expect(await checkRelease({ web, server })).toEqual([]);
  });

  it('finds the simulator in the web build and dev-auth in the server', async () => {
    const web = await build({
      '_nuxt/sim.js': 'const FORMAT="dev-unencrypted-v1";fetch("/api/dev/identities")',
    });
    const server = join(
      await build({ server: '\0/dev/identities\0dev-auth is enabled' }),
      'server',
    );
    const problems = await checkRelease({ web, server });
    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/^_nuxt\/sim\.js: contains the unencrypted development payload/);
    expect(problems.slice(2).every((p) => p.includes('--features dev-auth'))).toBe(true);
  });

  it("finds the HPKE library's X25519 in JavaScript in the web build", async () => {
    for (const code of [
      'throw new Error("invalid private or public key received")',
      'const x={adjustScalarBytes:e=>e}',
    ]) {
      const web = await build({ '_nuxt/hpke.js': code });
      const problems = await checkRelease({ web });
      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^_nuxt\/hpke\.js: contains the HPKE library's X25519/);
    }
  });
});
