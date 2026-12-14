import { openBrowserAuthorization } from '../src/adapters/browser-authorization.js';
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startServer, type StartedServer } from '../src/server/http.js';
import { warnInsecureNetworkListener } from '../src/server/browser-authorization.js';
import { issueBrowserCode } from './browser-session.js';

const home = mkdtempSync(join(tmpdir(), 'madarch-login-'));
const appFolder = join(home, 'app');
const options = { productHome: home, appFolder, port: 0, fillProcess: false, log: () => {} };
let server: StartedServer;
const loginHtml = '<!doctype html><title>Sign in</title>';

beforeAll(async () => {
  mkdirSync(join(appFolder, 'assets'), { recursive: true });
  writeFileSync(join(appFolder, 'login.html'), loginHtml);
  writeFileSync(join(appFolder, 'assets', 'login.js'), 'export {}');
  writeFileSync(join(appFolder, 'wiki-assets.json'), '{"login.html":{"file":"assets/login.js"}}');
  const folder = join(home, 'example');
  mkdirSync(folder);
  writeFileSync(join(folder, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
  server = await startServer(options);
});

afterAll(async () => {
  await server?.stop();
  rmSync(home, { recursive: true, force: true });
});

function exchange(url: string, body: unknown, origin = url) {
  return fetch(url + '/api/login', {
    method: 'POST',
    headers: { origin, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('the HTTP entry refuses data requests before routing to the home or a product', async () => {
  const { url } = server;
  expect(server.routes()).toEqual(expect.arrayContaining([
    { method: 'GET', path: '/healthz', access: 'pre-login' },
    { method: 'POST', path: '/api/login', access: 'pre-login' },
    { method: 'GET', path: '/assets/login.js', access: 'pre-login' },
    { method: 'ALL', path: '/products/:product/*', access: 'authenticated' },
    { method: 'GET', path: '/api/products', access: 'authenticated' },
    { method: 'GET', path: '/products/example/api/openapi.json', access: 'authenticated' },
    { method: 'GET', path: '/products/example/api/work', access: 'authenticated' },
  ]));
  expect(server.routes()).not.toContainEqual({ method: 'GET', path: '/api/openapi.json', access: 'authenticated' });
  for (const [method, path] of [
    ['GET', '/api/products'], ['POST', '/products/example/graphql'],
    ['GET', '/graphql'], ['GET', '/products/example/graphql'],
    ['GET', '/products/example/api/events'], ['GET', '/products/example/api/source'],
    ['GET', '/products/example/api/logs'], ['GET', '/products/example/api/status'],
    ['GET', '/products/example/api/openapi.json'], ['GET', '/products/example/api/agents'],
    ['GET', '/assets/wiki.js'], ['POST', '/login'], ['GET', '/api/auth/status'],
  ]) {
    const response = await fetch(url + path, { method, redirect: 'manual', headers: { accept: 'text/html' } });
    expect(response.status, method + ' ' + path).toBe(401);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('content-type'), method + ' ' + path).toContain('application/json');
    expect(await response.json()).toEqual({ error: { code: 'INVALID_TOKEN', message: expect.any(String) } });
  }
  expect(await fetch(url + '/healthz').then(response => response.status)).toBe(204);
  expect(await fetch(url + '/login').then(response => response.status)).toBe(200);
  expect(await fetch(url + '/assets/login.js').then(response => response.status)).toBe(200);
  expect(await fetch(url + '/login?product=private').then(response => response.status)).toBe(400);
});

async function signInPage(path: string, headers: Record<string, string> = { accept: 'text/html' }): Promise<Response> {
  return await fetch(server.url + path, { method: 'GET', redirect: 'manual', headers });
}

function expectSignInScreen(response: Response, path: string): Promise<void> {
  expect(response.status, path).toBe(401);
  expect(response.headers.get('content-type'), path).toBe('text/html; charset=utf-8');
  expect(response.headers.get('location'), path).toBeNull();
  expect(response.headers.get('cache-control'), path).toBe('no-store');
  expect(response.headers.get('referrer-policy'), path).toBe('no-referrer');
  expect(response.headers.get('vary'), path).toBe('Accept');
  return response.text().then(body => {
    expect(body, path).toBe(loginHtml);
    expect(body, path).not.toContain('example');
    expect(body, path).not.toContain('INVALID_TOKEN');
  });
}

test('a browser navigation without a session sees the sign-in screen, never the route it asked for', async () => {
  for (const path of ['/', '/products/example/', '/products/nope/whatever', '/products/example/render/diagram', '/products/example/login', '/products/api/', '/products/example/e/code.module/api']) {
    await expectSignInScreen(await signInPage(path), path);
  }
});

test('a page request carrying any credential still gets the strict JSON refusal', async () => {
  for (const path of ['/', '/products/example/', '/products/nope/whatever']) {
    for (const authorization of ['Bearer invalid-token', 'Bearer fill-token', 'Basic abc']) {
      const response = await signInPage(path, { accept: 'text/html', authorization });
      expect(response.status, path + ' ' + authorization).toBe(401);
      expect(response.headers.get('location')).toBeNull();
      expect(response.headers.get('content-type')).toContain('application/json');
      const body = await response.text();
      expect(body).not.toContain('<');
      expect(JSON.parse(body).error.code).toBe('INVALID_TOKEN');
    }
  }
});

test('a page request that is not a browser navigation keeps the strict JSON refusal', async () => {
  for (const [method, path, headers] of [
    ['POST', '/', { accept: 'text/html' }],
    ['POST', '/products/example/', { accept: 'text/html' }],
    ['GET', '/', { accept: 'application/json' }],
    ['GET', '/products/example/', { accept: '*/*' }],
    ['GET', '/'],
  ] as const) {
    const response = await fetch(server.url + path, { method, redirect: 'manual', headers: { ...headers } });
    expect(response.status, method + ' ' + path).toBe(401);
    expect(response.headers.get('location')).toBeNull();
    expect(response.headers.get('content-type')).toContain('application/json');
    expect(await response.json()).toEqual({ error: { code: 'INVALID_TOKEN', message: expect.any(String) } });
  }
});

test('a tree without the built sign-in page keeps the strict JSON refusal and reports no build state', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'madarch-login-empty-'));
  await server.stop();
  try {
    server = await startServer({ ...options, appFolder: empty });
    for (const path of ['/', '/products/example/']) {
      const response = await signInPage(path);
      expect(response.status, path).toBe(401);
      expect(response.headers.get('content-type')).toContain('application/json');
      expect(await response.json()).toEqual({ error: { code: 'INVALID_TOKEN', message: expect.any(String) } });
    }
  } finally {
    await server.stop();
    server = await startServer(options);
    rmSync(empty, { recursive: true, force: true });
  }
});

function localSignIn(headers: Record<string, string>, body: unknown = {}) {
  return fetch(server.url + '/api/auth/local', {
    method: 'POST', redirect: 'manual',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

test('the local one-click sign-in answers only this site, opens a persistent session, and keeps the CSRF rule', async () => {
  const { url } = server;
  expect(server.routes()).toContainEqual({ method: 'POST', path: '/api/auth/local', access: 'pre-login' });
  for (const headers of [{}, { origin: 'https://example.invalid' }, { origin: 'null' }] as Record<string, string>[]) {
    const response = await localSignIn(headers);
    expect(response.status, JSON.stringify(headers)).toBe(403);
    expect(response.headers.getSetCookie()).toEqual([]);
    expect(response.headers.get('location')).toBeNull();
  }
  const bearer = await localSignIn({ origin: url, authorization: 'Bearer invalid-token' });
  expect(bearer.status).toBe(401);
  expect(bearer.headers.getSetCookie()).toEqual([]);
  expect(bearer.headers.get('content-type')).toContain('application/json');
  expect((await bearer.json()).error.code).toBe('INVALID_TOKEN');
  const substituted = await localSignIn({ origin: url, authorization: 'Bearer invalid-token' }, { author: 'example' });
  expect(substituted.status).toBe(400);
  expect(substituted.headers.getSetCookie()).toEqual([]);
  expect((await substituted.json()).error).toMatchObject({ code: 'INVALID_ARGUMENT', path: '/author' });
  expect((await localSignIn({ origin: url }, { next: '/' })).status).toBe(400);
  expect((await localSignIn({ origin: url }, null)).status).toBe(400);
  expect((await fetch(url + '/api/auth/local', { method: 'POST', redirect: 'manual', headers: { origin: url, 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415);
  const signedIn = await localSignIn({ origin: url });
  expect(signedIn.status).toBe(204);
  const cookies = signedIn.headers.getSetCookie();
  expect(cookies).toHaveLength(2);
  const session = cookies.find(cookie => cookie.startsWith('madarch-session='))!;
  const csrf = cookies.find(cookie => cookie.startsWith('madarch-csrf='))!;
  expect(session).toContain('HttpOnly');
  expect(session).toContain('SameSite=Lax');
  expect(session).toMatch(/Max-Age=[1-9]\d+/);
  expect(session).not.toContain('Secure');
  expect(csrf).toContain('SameSite=Lax');
  const cookie = cookies.map(item => item.split(';')[0]).join('; ');
  const csrfHeader = csrf.split(';')[0]!.split('=')[1]!;
  expect(await authenticatedOwner(home, session)).toMatch(/^[0-9a-f-]{36}$/u);
  expect(await fetch(url + '/api/products', { headers: { cookie } }).then(response => response.status)).toBe(200);
  await server.stop();
  server = await startServer(options);
  expect(await fetch(server.url + '/api/products', { headers: { cookie } }).then(response => response.status)).toBe(200);
  const refused = await fetch(server.url + '/products/missing/api/reset', {
    method: 'POST', headers: { cookie, origin: server.url },
  });
  expect(refused.status).toBe(403);
  const allowed = await fetch(server.url + '/products/missing/api/reset', {
    method: 'POST', headers: { cookie, origin: server.url, 'x-madarch-csrf': csrfHeader },
  });
  expect(allowed.status).toBe(404);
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
  const { url } = server;
  const code = await issueBrowserCode(home);
  expect(await fetch(url + '/login#code=' + code).then(response => response.status)).toBe(200);
  expect((await fetch(url + '/api/login?code=' + code, { redirect: 'manual' })).status).toBe(401);
  expect((await fetch(url + '/api/auth/cli/exchange?code=' + code, { redirect: 'manual' })).status).toBe(401);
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
  const originalOwnerId = await authenticatedOwner(home, session);
  await server.stop();
  server = await startServer(options);
  expect(await fetch(server.url + '/api/products', { headers }).then(response => response.status)).toBe(200);
  const nextSession = (await exchange(server.url, { code: await issueBrowserCode(home) })).headers.getSetCookie()[0]!;
  expect(await authenticatedOwner(home, nextSession)).toBe(originalOwnerId);
  for (const origin of [undefined, server.url, 'https://example.invalid']) {
    const requestHeaders = new Headers(headers);
    if (origin !== undefined) requestHeaders.set('origin', origin);
    expect(await fetch(server.url + '/products/missing/api/reset', { method: 'POST', headers: requestHeaders }).then(response => response.status)).toBe(403);
  }
  const csrf = cookies.find(cookie => cookie.startsWith('madarch-csrf='))!.split(';')[0]!.split('=')[1]!;
  const wrongCsrf = (csrf[0] === 'A' ? 'B' : 'A') + csrf.slice(1);
  for (const [origin, token] of [['https://example.invalid', csrf], [server.url, wrongCsrf]] as const) {
    const denied = await fetch(server.url + '/products/missing/api/reset', {
      method: 'POST', headers: { ...headers, origin, 'x-madarch-csrf': token },
    });
    expect(denied.status).toBe(403);
  }
  const allowed = await fetch(server.url + '/products/missing/api/reset', {
    method: 'POST', headers: { ...headers, origin: server.url, 'x-madarch-csrf': csrf },
  });
  expect(allowed.status).toBe(404);
  expect(await fetch(server.url + '/api/products', { headers: { ...headers, authorization: 'Bearer unrelated' } }).then(response => response.status)).toBe(401);
});


test('the single-product listener has the same closed entry', async () => {
  await server.stop();
  const folder = join(home, 'example');
  const single = { ...options, productHome: undefined };
  server = await startServer({ ...single, productFolder: folder });
  expect(server.routes()).toContainEqual({ method: 'GET', path: '/api/openapi.json', access: 'authenticated' });
  expect(server.routes()).not.toContainEqual({ method: 'GET', path: '/products/example/api/openapi.json', access: 'authenticated' });
  for (const path of ['/', '/api/products', '/api/openapi.json', '/api/events', '/api/status', '/sources']) {
    expect((await fetch(server.url + path, { redirect: 'manual' })).status, path).toBe(401);
  }
  expect((await fetch(server.url + '/login')).status).toBe(200);
});

test('the daemon prints its HTTPS proxy URL and confirms browser sign-in through TLS', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-proxy-login-'));
  const products = join(root, 'products');
  const key = join(root, 'key.pem');
  const cert = join(root, 'cert.pem');
  const generated = Bun.spawnSync(['openssl', 'req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1',
    '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert]);
  let proxy: ReturnType<typeof Bun.serve> | undefined;
  let upstream: string | undefined;
  let started = false;
  const env = { ...process.env };
  delete env.MADARCH_APP;
  const binary = process.env.MADARCH_TEST_RELEASE_BINARY;
  const command = binary === undefined ? [process.execPath, 'scripts/madarch.ts'] : [binary];
  const run = async (args: string[], expected = 0) => {
    const child = Bun.spawn([...command, ...args, '--home', products], {
      env, stdout: 'pipe', stderr: 'pipe', signal: AbortSignal.timeout(45_000),
    });
    const [code, out, err] = await Promise.all([child.exited, new Response(child.stdout).text(), new Response(child.stderr).text()]);
    expect(code, err).toBe(expected);
    return out;
  };
  try {
    expect(generated.exitCode, generated.stderr.toString()).toBe(0);
    const trustedCert = readFileSync(cert);
    if (binary === undefined) {
      env.MADARCH_APP = join(root, 'app');
      const dist = join(env.MADARCH_APP, 'dist');
      mkdirSync(join(dist, 'assets'), { recursive: true });
      writeFileSync(join(dist, 'index.html'), '<!doctype html><title>Wiki</title>');
      writeFileSync(join(dist, 'login.html'), '<!doctype html><title>Sign in</title>');
      writeFileSync(join(dist, 'assets', 'login.js'), 'export {}');
      writeFileSync(join(dist, 'wiki-assets.json'), '{"login.html":{"file":"assets/login.js"}}');
    }
    proxy = Bun.serve({
      hostname: '127.0.0.1', port: 0, tls: { key: Bun.file(key), cert: trustedCert },
      async fetch(request) {
        if (upstream === undefined) return new Response(null, { status: 503 });
        const target = new URL(request.url);
        const headers = new Headers(request.headers);
        headers.set('host', target.host);
        headers.set('x-forwarded-proto', 'https');
        return await fetch(upstream + target.pathname + target.search, {
          method: request.method, headers, body: request.body, redirect: 'manual',
        });
      },
    });
    const external = proxy.url.origin;
    Object.assign(env, { MADARCH_PUBLIC_URL: external });
    started = true;
    const output = await run(['start', '--port', '0', '--no-open']);
    upstream = output.match(/http:\/\/127\.0\.0\.1:\d+/u)?.[0];
    expect(upstream).toBeDefined();
    const prefix = external + '/login#';
    expect(output.split('\n').some(line => line.startsWith(prefix))).toBe(true);
    // A later shell can recover the external origin from the running installation.
    Reflect.deleteProperty(env, 'MADARCH_PUBLIC_URL');
    const printed = (await run(['login', '--no-open'])).trim();
    expect(printed.startsWith(prefix)).toBe(true);
    const code = new URLSearchParams(new URL(printed).hash.slice(1)).get('code');
    const request = (path: string, init?: RequestInit) => fetch(external + path, {
      ...init, signal: AbortSignal.timeout(10_000), tls: { ca: trustedCert },
    });
    expect((await request('/login')).status).toBe(200);
    const body = JSON.stringify({ code });
    const rejected = await request('/api/login', { method: 'POST', body, headers: { origin: upstream!, 'content-type': 'application/json' } });
    expect(rejected.status).toBe(403);
    const signedIn = await request('/api/login', { method: 'POST', body, headers: { origin: external, 'content-type': 'application/json' } });
    expect(signedIn.status).toBe(204);
    const cookies = signedIn.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    for (const cookie of cookies) expect(cookie).toContain('Secure');
    const pairs = cookies.map(cookie => cookie.split(';')[0]);
    const cookie = pairs.join('; ');
    const csrf = pairs.find(pair => pair?.startsWith('madarch-csrf='))?.split('=')[1];
    expect(csrf).toBeDefined();
    expect((await request('/', { headers: { cookie } })).status).toBe(200);
    const write = await request('/products/missing/api/reset', {
      method: 'POST', headers: { cookie, origin: external, 'x-madarch-csrf': csrf! },
    });
    expect(write.status).toBe(404);

    const product = join(products, 'example');
    mkdirSync(product);
    writeFileSync(join(product, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
    const refused = await run(['work', 'list', '--product', product, '--json'], 1);
    expect(JSON.parse(refused).error).toMatchObject({
      code: 'INVALID_TOKEN', message: expect.stringContaining('Explicit sign-in is required'),
    });
  } finally {
    proxy?.stop(true);
    try { if (started) await run(['stop']); }
    finally { rmSync(root, { recursive: true, force: true }); }
  }
}, 120_000);

test('insecure network listeners warn', () => {
  const warnings: string[] = [];
  for (const address of ['http://127.0.0.1', 'http://[::1]', 'https://192.0.2.1', 'http://192.0.2.1']) {
    warnInsecureNetworkListener(new URL(address), line => warnings.push(line));
  }
  expect(warnings).toEqual(['Warning: madarch is listening on the network without HTTPS.']);
});
