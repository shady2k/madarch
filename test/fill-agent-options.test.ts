import { afterAll, beforeAll, expect, test } from 'bun:test';
import { join } from 'node:path';
import { Hono } from 'hono';
import { mountOperations } from '../src/server/operations.js';

let api: ReturnType<typeof Bun.serve>;
beforeAll(() => {
  const app = new Hono();
  mountOperations(app, { audience: 'published', permissions: ['fill'], read: async () => { throw new Error('Unexpected graph read'); } });
  api = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch });
});
afterAll(async () => { await api.stop(true); });

test('fill exposes agent and cap and promises prerequisites only', async () => {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '../scripts/madarch.ts'), 'fill', 'start', '--help'], { stdout: 'pipe', stderr: 'pipe' });
  const [status, text] = await Promise.all([child.exited, new Response(child.stdout).text()]);
  expect(status).toBe(0);
  expect(text).toContain('--agent');
  expect(text).toContain('--token-cap');
  // The run's own bounds (madarch-huq3.2): what it may plan and how many attempts one generation gets.
  expect(text).toContain('--max-units');
  expect(text).toContain('--retries');
  expect(text).not.toContain('kinds that need it');
});

for (const [flag, value] of [['--max-units', '0'], ['--max-units', '-1'], ['--max-units', '1.5'], ['--max-units', 'two'], ['--retries', '-1'], ['--retries', '1.5'], ['--retries', 'two']] as const) {
  test(`fill refuses ${flag} ${value} before execution`, async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '../scripts/madarch.ts'), 'fill', 'start', flag, value, '--api-url', api.url.origin], { stdout: 'pipe', stderr: 'pipe' });
    const [status, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(status).toBe(2);
    expect(error).toContain('operation input schema');
  });
}

for (const cap of ['0', '-1', '1.5', 'NaN']) {
  test(`fill refuses invalid token cap ${cap} before execution`, async () => {
    const child = Bun.spawn([process.execPath, join(import.meta.dir, '../scripts/madarch.ts'), 'fill', 'start', '--token-cap', cap, '--api-url', api.url.origin], { stdout: 'pipe', stderr: 'pipe' });
    const [status, error] = await Promise.all([child.exited, new Response(child.stderr).text()]);
    expect(status).toBe(2);
    expect(error).toContain('operation input schema');
  });
}
