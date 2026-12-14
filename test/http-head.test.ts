/**
 * A `HEAD` is what a `GET` means without a body: the framework answers it with the path's GET route and hands the
 * handler the `HEAD` method. A handler that reads under GET and writes under every other method would then write on a
 * check (`POST /api/reset` removes the graph and the generated pages), and the change stream would open a subscription
 * and a timer no reader can end. No registered route answers HEAD: it is the 405 the server answered before Hono, with
 * the same `allow`. The home's pages and the app's files still answer HEAD, because no route is registered for them.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { browserSession } from './browser-session.js';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StartedServer } from '../src/server/http.js';
import { startPreparedServer } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY, makeProduct } from './knowledge-fixture.js';

let work = '';
let server: StartedServer | undefined;
let browserFetch: Awaited<ReturnType<typeof browserSession>>;

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'madarch-http-head-'));
  const repository = join(work, 'code');
  mkdirSync(repository, { recursive: true });
  const env = gitEnv(SAMPLE_IDENTITY);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repository, env });
  writeFileSync(join(repository, 'README.md'), '# Code\n');
  execFileSync('git', ['add', '-A'], { cwd: repository, env });
  execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-qm', 'first'], { cwd: repository, env });
  const home = join(work, 'products');
  makeProduct(home, 'shop', repository, 'shop-code');
  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>app</title>');
  server = await startPreparedServer({ productHome: home, appFolder: app, knowledgeRoot: join(work, 'store'), port: 0, log: () => undefined, errorLog: () => undefined });
  browserFetch = await browserSession(server.url, home);
}, 120_000);

afterAll(async () => {
  await server?.stop();
  if (work !== '') rmSync(work, { recursive: true, force: true });
});

test('a HEAD on the reset route answers 405 and never reaches the reset', async () => {
  const preview = await browserFetch(`${server!.url}/products/shop/api/reset`);
  expect(preview.status).toBe(200);
  const plan = await preview.json();
  const checked = await browserFetch(`${server!.url}/products/shop/api/reset`, { method: 'HEAD' });
  expect(checked.status).toBe(405);
  expect(checked.headers.get('allow')).toBe('GET, POST');
  // A reset would have removed the plan's pages and emptied the store; the product still answers what it did.
  expect(await (await browserFetch(`${server!.url}/products/shop/api/reset`)).json()).toEqual(plan);
  expect((await browserFetch(`${server!.url}/products/shop/api/status`)).status).toBe(200);
}, 60_000);

test('a HEAD on a route that reads and writes answers the read method, never the write one', async () => {
  const settings = await browserFetch(`${server!.url}/products/shop/api/settings`, { method: 'HEAD' });
  expect(settings.status).toBe(405);
  expect(settings.headers.get('allow')).toBe('GET, POST');
  expect((await browserFetch(`${server!.url}/products/shop/api/product-settings`, { method: 'HEAD' })).status).toBe(405);
}, 60_000);

test('a HEAD on the change stream opens no subscription', async () => {
  const events = await browserFetch(`${server!.url}/products/shop/api/events`, { method: 'HEAD' });
  expect(events.status).toBe(405);
  expect(events.headers.get('allow')).toBe('GET');
  // The stream still opens for a reader that reads it, so the refusal is the check's, not the route's.
  const reader = new AbortController();
  try {
    const opened = await browserFetch(`${server!.url}/products/shop/api/events`, { signal: reader.signal });
    expect(opened.status).toBe(200);
    expect(opened.headers.get('content-type') ?? '').toContain('text/event-stream');
    await opened.body?.cancel();
  } finally {
    reader.abort();
  }
}, 60_000);

test('the home pages and the app files still answer a HEAD, as they always did', async () => {
  for (const path of ['/products/shop/', '/products/shop/p/product-settings']) {
    const response = await browserFetch(`${server!.url}${path}`, { method: 'HEAD' });
    expect({ path, status: response.status }).toEqual({ path, status: 200 });
    expect(await response.text()).toBe('');
  }
}, 60_000);

test('the route and the refusal beside it judge one path, whatever its escapes', async () => {
  // The framework matches the path with its percent escapes read; the refusal reads the same form, so a wrong method
  // on an escaped path is the 405 its route answers, and an escaped unknown path is the 404 its escape spells.
  expect((await browserFetch(`${server!.url}/products/shop/api/%73tatus`)).status).toBe(200);
  const refused = await browserFetch(`${server!.url}/products/shop/api/%73tatus`, { method: 'DELETE' });
  expect(refused.status).toBe(405);
  expect(refused.headers.get('allow')).toBe('GET');
  const unknown = await browserFetch(`${server!.url}/products/shop/api/%6eope`);
  expect(unknown.status).toBe(404);
  const refusedBody = await unknown.json() as { message?: string; error?: { message?: string } };
  expect(refusedBody.message ?? refusedBody.error?.message ?? '').toContain('no such path "/api/nope"');
}, 60_000);

test('a product reset leaves its delegated grant in the installation database', async () => {
  const product = server!.url + '/products/shop';
  const created = await browserFetch(product + '/api/access-tokens', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
      name: 'Read script', productScope: 'current', actions: ['read'],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }),
  });
  expect(created.status).toBe(201);
  const { token, access } = await created.json();
  const read = () => fetch(product + '/api/product', { headers: { authorization: 'Bearer ' + token } });
  expect((await read()).status).toBe(200);
  const reset = await browserFetch(product + '/api/reset', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  expect(reset.status, await reset.clone().text()).toBe(200);
  expect((await read()).status).toBe(200);
  const listed = await browserFetch(product + '/api/access-tokens');
  expect((await listed.json()).data).toEqual(expect.arrayContaining([expect.objectContaining({ id: access.id })]));
}, 60_000);
