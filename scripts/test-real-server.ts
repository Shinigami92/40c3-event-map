/**
 * Runs the tests that need the real server (SPEC.md §8.3): builds it with `dev-auth`,
 * starts it on a free local port, runs the `*.e2e.test.ts` files and the smoke test
 * (`pnpm smoke`) against it and stops it.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';

const build = spawnSync(
  'cargo',
  ['build', '--locked', '-p', 'event-map-server', '--features', 'dev-auth'],
  { stdio: 'inherit' },
);
if (build.status !== 0) process.exit(build.status ?? 1);

const port = await new Promise<number>((resolve, reject) => {
  const probe = createServer();
  probe.once('error', reject);
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address();
    probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
  });
});
const url = `http://127.0.0.1:${port}`;
const server = spawn('target/debug/event-map-server', {
  env: { ...process.env, BIND_ADDR: `127.0.0.1:${port}`, RUST_LOG: 'warn' },
  stdio: 'inherit',
});

let status = 1;
try {
  const deadline = Date.now() + 10_000;
  while (
    !(await fetch(`${url}/health`).then(
      (r) => r.ok,
      () => false,
    ))
  ) {
    if (Date.now() > deadline) throw new Error('server did not start');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const tests = spawnSync('pnpm', ['exec', 'vitest', 'run', 'e2e.test'], {
    stdio: 'inherit',
    env: { ...process.env, EVENT_MAP_SERVER_URL: url },
  });
  // The production smoke test, against this server (it uses no development routes).
  const smoke = spawnSync(
    'node',
    ['packages/synthetic/src/smoke.ts', 'http://localhost:3040', '--api', url, '--skip-static'],
    { stdio: 'inherit' },
  );
  status = tests.status || smoke.status || 0;
} finally {
  server.kill();
}
process.exit(status);
