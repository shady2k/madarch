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

/**
 * A refused run states the machine code and the field it refused (ALX-3803), so a client acts on the answer instead of
 * guessing a smaller number; the reason names the bound the value broke (ALX-3700).
 */
async function refusalOf(...args: readonly string[]): Promise<{ code: string; message: string; path?: string }> {
  const child = Bun.spawn([process.execPath, join(import.meta.dir, '../scripts/madarch.ts'), 'fill', 'start', ...args, '--api-url', api.url.origin, '--json'], { stdout: 'pipe', stderr: 'pipe' });
  const [status, output, error] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
  expect({ status, stderr: error }).toEqual({ status: 2, stderr: '' });
  return (JSON.parse(output) as { error: { code: string; message: string; path?: string } }).error;
}

for (const [flag, value, path, reason] of [
  ['--max-units', '0', '/maxUnits', 'Too small: expected number to be >0'],
  ['--max-units', '-1', '/maxUnits', 'Too small: expected number to be >0'],
  ['--max-units', '1.5', '/maxUnits', 'Invalid input: expected number, received string'],
  ['--max-units', 'two', '/maxUnits', 'Invalid input: expected number, received string'],
  ['--retries', '-1', '/retries', 'Too small: expected number to be >=0'],
  ['--retries', '1.5', '/retries', 'Invalid input: expected number, received string'],
  ['--retries', 'two', '/retries', 'Invalid input: expected number, received string'],
] as const) {
  test(`fill refuses ${flag} ${value} before execution`, async () => {
    const error = await refusalOf(flag, value);
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.path).toBe(path);
    expect(error.message).toContain(reason);
  });
}

for (const [cap, reason] of [
  ['0', 'Too small: expected number to be >0'],
  ['-1', 'Too small: expected number to be >0'],
  ['1.5', 'Invalid input: expected number, received string'],
  ['NaN', 'Invalid input: expected number, received string'],
] as const) {
  test(`fill refuses invalid token cap ${cap} before execution`, async () => {
    const error = await refusalOf('--token-cap', cap);
    expect(error.code).toBe('INVALID_ARGUMENT');
    expect(error.path).toBe('/tokenCap');
    expect(error.message).toContain(reason);
  });
}
