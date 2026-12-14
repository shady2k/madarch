import { openBrowserAuthorization } from '../src/adapters/browser-authorization.js';
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type StartedServer } from '../src/server/http.js';
import { createHttpAccess, warnInsecureNetworkListener } from '../src/server/browser-authorization.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { productStoreFolder, knowledgeRootOf, storeDatabasePath } from '../src/product/store.js';
import { startPreparedServer } from './prepared-server.js';
import { requestStoreReset } from '../src/product/store-preparation.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { issueBrowserCode } from './browser-session.js';

let home: string | undefined;
let server: StartedServer | undefined;

afterEach(async () => {
  await server?.stop();
  server = undefined;
  if (home !== undefined) rmSync(home, { recursive: true, force: true });
  home = undefined;
});

async function fixture(withProduct = false) {
  const productHome = home = mkdtempSync(join(tmpdir(), 'madarch-login-'));
  const appFolder = join(home, 'app');
  mkdirSync(join(appFolder, 'assets'), { recursive: true });
  writeFileSync(join(appFolder, 'login.html'), '<!doctype html><title>Sign in</title>');
  writeFileSync(join(appFolder, 'assets', 'login.js'), 'export {}');
  writeFileSync(join(appFolder, 'wiki-assets.json'), '{"login.html":{"file":"assets/login.js"}}');
  const options = { productHome, appFolder, port: 0, fillProcess: false, log: () => {} };
  if (withProduct) {
    const folder = join(productHome, 'example');
    mkdirSync(folder);
    writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
    server = await startPreparedServer(options);
  } else server = await startServer(options);
  return { options, productHome, url: server.url };
}

function exchange(url: string, body: unknown, origin = url) {
  return fetch(url + '/api/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('the HTTP entry refuses data requests before routing to the home or a product', async () => {
  const { url } = await fixture();
  for (const [method, path] of [
    ['GET', '/'], ['GET', '/api/products'], ['POST', '/products/example/graphql'],
    ['GET', '/products/example/api/events'], ['GET', '/products/example/render/diagram'],
    ['GET', '/products/example/api/source'], ['GET', '/products/example/api/logs'],
    ['GET', '/products/example/api/status'], ['GET', '/products/example/api/openapi.json'],
    ['GET', '/products/example/api/agents'], ['GET', '/products/example/'],
    ['GET', '/assets/wiki.js'], ['POST', '/login'], ['GET', '/products/example/login'],
  ]) {
    const response = await fetch(url + path, { method, redirect: 'manual', headers: { accept: 'text/html' } });
    expect(response.status, method + ' ' + path).toBe(401);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toEqual({ error: { code: 'INVALID_TOKEN', message: expect.any(String) } });
  }
  expect(await fetch(url + '/healthz').then(response => response.status)).toBe(204);
  expect(await fetch(url + '/login').then(response => response.status)).toBe(200);
  expect(await fetch(url + '/assets/login.js').then(response => response.status)).toBe(200);
  expect(await fetch(url + '/login?product=private').then(response => response.status)).toBe(400);
});

async function authenticatedOwner(home: string, cookie: string): Promise<string> {
  const secret = cookie.split(';', 1)[0]!.slice('madarch-session='.length);
  const authorization = await openBrowserAuthorization(home);
  try {
    const principal = await authorization.authenticate(secret);
    expect(principal?.ownerId).toMatch(/^[0-9a-f-]{36}$/u);
    return principal!.ownerId;
  } finally { await authorization.close(); }
}

test('one POST wins a code exchange, and its persistent cookie signs in after restart', async () => {
  const { options, productHome, url } = await fixture();
  const code = await issueBrowserCode(productHome);
  expect(await fetch(url + '/login#code=' + code).then(response => response.status)).toBe(200);
  expect((await exchange(url, { code, author: 'anything' })).status).toBe(400);
  expect((await exchange(url, { code }, 'https://example.invalid')).status).toBe(403);
  const replies = await Promise.all([exchange(url, { code }), exchange(url, { code })]);
  expect(replies.map(response => response.status).sort()).toEqual([204, 401]);
  const cookies = replies.find(response => response.status === 204)!.headers.getSetCookie();
  const session = cookies.find(cookie => cookie.startsWith('madarch-session='))!;
  expect(session).toContain('HttpOnly');
  expect(session).toContain('SameSite=Lax');
  expect(session).toMatch(/Max-Age=[1-9]\d+/);
  expect(session).not.toContain('Secure');
  const headers = { cookie: cookies.map(cookie => cookie.split(';')[0]).join('; ') };
  const originalOwnerId = await authenticatedOwner(productHome, session);
  await server!.stop();
  server = await startServer(options);
  expect(await fetch(server.url + '/api/products', { headers }).then(response => response.status)).toBe(200);
  const nextSession = (await exchange(server.url, { code: await issueBrowserCode(productHome) })).headers.getSetCookie()[0]!;
  expect(await authenticatedOwner(productHome, nextSession)).toBe(originalOwnerId);
  for (const origin of [undefined, server.url, 'https://example.invalid']) {
    const requestHeaders = new Headers(headers);
    if (origin !== undefined) requestHeaders.set('origin', origin);
    expect(await fetch(server.url + '/products/example/api/reset', { method: 'POST', headers: requestHeaders }).then(response => response.status)).toBe(403);
  }
  const csrf = cookies.find(cookie => cookie.startsWith('madarch-csrf='))!.split(';')[0]!.split('=')[1]!;
  const allowed = await fetch(server.url + '/products/example/api/reset', {
    method: 'POST', headers: { ...headers, origin: server.url, 'x-madarch-csrf': csrf },
  });
  expect(allowed.status).toBe(404);
  expect(await fetch(server.url + '/api/products', { headers: { ...headers, authorization: 'Bearer unrelated' } }).then(response => response.status)).toBe(401);
});


test('the single-product listener has the same closed entry', async () => {
  const { options, productHome } = await fixture();
  await server!.stop();
  const folder = join(productHome, 'example');
  mkdirSync(folder);
  writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
  const { productHome: _home, ...single } = options;
  server = await startServer({ ...single, productFolder: folder });
  for (const path of ['/', '/api/products', '/api/openapi.json', '/api/events', '/api/status', '/sources']) {
    expect((await fetch(server.url + path, { redirect: 'manual' })).status, path).toBe(401);
  }
  expect((await fetch(server.url + '/login')).status).toBe(200);
});

test('product reset preserves the installation session and never puts authorization tables in the graph', async () => {
  const { url, productHome } = await fixture(true);
  const signedIn = await exchange(url, { code: await issueBrowserCode(productHome) });
  expect(signedIn.status).toBe(204);
  const cookies = signedIn.headers.getSetCookie().map(cookie => cookie.split(';')[0]!);
  const headers = { cookie: cookies.join('; ') };
  const graphStore = storeDatabasePath(productStoreFolder(join(productHome, 'example'), knowledgeRootOf(productHome)));
  await requestStoreReset(graphStore, withManifestContract(EMPTY_CONTRACT));
  expect((await fetch(url + '/api/products', { headers })).status).toBe(200);

  const graph = await createDatabaseOwner({ store: graphStore, connectOnly: true });
  try {
    const found = await graph.run(tx => tx.query(
      "SELECT tablename FROM pg_catalog.pg_tables WHERE tablename IN ('auth_principals', 'auth_login_codes', 'auth_browser_sessions')",
    ));
    expect(found.rows).toEqual([]);
  } finally { await graph.close(); }
});

test('HTTPS adds Secure to the session cookie and network HTTP alone warns', async () => {
  const { productHome } = await fixture();
  const authorization = await openBrowserAuthorization(productHome);
  try {
    const access = createHttpAccess({
      authorization, appFolder: undefined, daemonToken: undefined,
    });
    const body = JSON.stringify({ code: await authorization.issueCode() });
    const response = await access.fetch(new Request('https://example.invalid/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': String(body.length), origin: 'https://example.invalid' },
      body,
    }), () => { throw new Error('Sign-in must finish at the HTTP boundary'); });
    expect(response.status).toBe(204);
    expect(response.headers.getSetCookie()[0]).toContain('Secure');
  } finally { await authorization.close(); }
  const warnings: string[] = [];
  for (const address of ['http://127.0.0.1', 'http://[::1]', 'https://192.0.2.1', 'http://192.0.2.1']) {
    warnInsecureNetworkListener(new URL(address), line => warnings.push(line));
  }
  expect(warnings).toEqual(['Warning: madarch is listening on the network without HTTPS.']);
});
