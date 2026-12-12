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

for (const [flag, path, invalidValues] of [
  ['--max-units', '/maxUnits', ['0', '-1', '1.5', 'two']],
  ['--retries', '/retries', ['-1', '1.5', 'two']],
  ['--token-cap', '/tokenCap', ['0', '-1', '1.5', 'NaN']],
] as const) {
  for (const value of invalidValues) {
    test(`fill refuses ${flag} ${value} before execution`, async () => {
      const child = Bun.spawn([process.execPath, join(import.meta.dir, '../scripts/madarch.ts'), 'fill', 'start', flag, value, '--api-url', api.url.origin, '--json'], { stdout: 'pipe', stderr: 'pipe' });
      const [status, output] = await Promise.all([child.exited, new Response(child.stdout).text()]);
      expect(status).toBe(2);
      const { error } = JSON.parse(output);
      expect(error).toMatchObject({ code: 'INVALID_ARGUMENT', path });
      if (value === '0') expect(error.message).toContain('Too small: expected number to be >0');
    });
  }
}
