import { expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { prepareBrowserAuthorization } from '../src/adapters/schemas/browser-authorization.js';
import { startServer } from '../src/server/http.js';
import { authorizationRouteViolations, commanderLeaves } from '../scripts/check/architecture/surfaces.js';
import { main } from '../src/product/cli.js';
import { createWikiPart, serveAppAssets } from '../src/server/wiki-app.js';

test('the installation database has exactly the service tables in ADR 0039 §33', async () => {
  const adr = readFileSync(new URL('../docs/decisions/0039-core-graph-model.md', import.meta.url), 'utf8');
  const section = adr.split(/^### 33\. /m)[1]?.split(/^### 34\. /m)[0];
  const inventory = section?.match(/^<!-- BEGIN AUTHORIZATION TABLES -->\r?\n([\s\S]+?)^<!-- END AUTHORIZATION TABLES -->$/m)?.[1];
  if (inventory === undefined) throw new Error('ADR 0039 §33 has no authorization table inventory.');
  const expectedTables = inventory.trimEnd().split(/\r?\n/).map(line => {
    const table = /^- `(public\.[a-z][a-z0-9_]*)`(?: .*)?$/.exec(line)?.[1];
    if (table === undefined) throw new Error('Invalid authorization table in ADR 0039 §33: ' + line);
    return table;
  }).sort();
  const home = mkdtempSync(join(tmpdir(), 'authorization-inventory-'));
  const owner = await prepareBrowserAuthorization(home);
  try {
    const { rows } = await owner.run(tx => tx.query<{ name: string }>(`
      SELECT schemaname || '.' || tablename AS name FROM pg_catalog.pg_tables
      WHERE schemaname NOT IN ('pg_catalog', 'information_schema')
      ORDER BY (schemaname || '.' || tablename) COLLATE "C"
    `));
    expect(rows.map(row => row.name)).toEqual(expectedTables);
    await owner.run(tx => tx.query('CREATE TABLE stray_service_table (id int)'));
    await expect(prepareBrowserAuthorization(home)).rejects.toThrow('stray_service_table');
  } finally {
    await owner.close();
  }
});

test('the surface gate rejects an unclassified route and an extra pre-login route', () => {
  const findings = authorizationRouteViolations([
    { method: 'GET', path: '/unclassified' },
    { method: 'GET', path: '/unexpected-public', access: 'pre-login' },
  ], new Set());
  expect(findings.map(finding => finding.symbol)).toEqual(expect.arrayContaining([
    'GET /unclassified has no authorization classification',
    'GET /unexpected-public is outside the pre-login allowlist',
  ]));
});

test('only the POST form of local sign-in belongs on the pre-login allowlist', () => {
  const path = '/api/auth/local';
  const findings = authorizationRouteViolations([
    { method: 'POST', path, access: 'pre-login' },
    { method: 'GET', path, access: 'pre-login' },
    { method: 'POST', path, access: 'authenticated' },
  ], new Set());
  expect(findings.filter(finding => finding.symbol?.includes(path)).map(finding => finding.symbol)).toEqual([
    'GET /api/auth/local is outside the pre-login allowlist',
    'POST /api/auth/local shadows a pre-login route',
  ]);
});

test('the CLI rejects an unknown option at every published command', async () => {
  const output: string[] = [];
  const stderr = spyOn(process.stderr, 'write').mockImplementation(value => { output.push(String(value)); return true; });
  const consoleError = spyOn(console, 'error').mockImplementation((...values) => { output.push(values.join(' ')); });
  const invocations = new Map([
    ['repo', ['repo', 'add']],
    ['catalogue', ['catalogue', 'update']],
    ['connect', ['connect', '--name', 'Fixture']],
  ]);
  try {
    for (const leaf of [...commanderLeaves('published'), ['fill', '--probe-acp']]) {
      const command = invocations.get(leaf[0]!) ?? leaf;
      output.length = 0;
      const flag = '--unknown-authorization-test-option';
      const exit = await main([...command, flag]);
      expect(exit, command.join(' ')).toBe(2);
      expect(output.join('\n'), command.join(' ')).toMatch(/unknown option.*--unknown-authorization-test-option/i);
    }
  } finally {
    consoleError.mockRestore();
    stderr.mockRestore();
  }
});

test('both HTTP modes enforce JSON refusals for data requests and unauthenticated Bearer requests', async () => {
  const home = mkdtempSync(join(tmpdir(), 'authorization-surfaces-'));
  const product = join(home, 'example');
  const app = join(home, 'app');
  mkdirSync(product);
  mkdirSync(join(app, 'assets'), { recursive: true });
  writeFileSync(join(product, 'workspace.yaml'), 'schemaVersion: 1\nid: example\nname: Example\n');
  writeFileSync(join(app, 'index.html'), '<title>Wiki</title>');
  writeFileSync(join(app, 'login.html'), '<title>Sign in</title>');
  writeFileSync(join(app, 'assets', 'login.js'), '/* Sign-in fixture */');
  writeFileSync(join(app, 'assets', 'wiki.js'), '/* Wiki fixture */');
  writeFileSync(join(app, 'wiki-assets.json'), JSON.stringify({
    'login.html': { file: 'assets/login.js' }, 'index.html': { file: 'assets/wiki.js' },
  }));
  const loginAssets = new Set([
    '/assets/login.js', '/fonts/GeistVariable.woff2', '/fonts/GeistVariable-Italic.woff2',
    '/fonts/GeistMonoVariable.woff2', '/fonts/GeistMonoVariable-Italic.woff2',
    '/fonts/SourceSerif4Variable-Roman.woff2', '/fonts/SourceSerif4Variable-Italic.woff2',
  ]);
  for (const options of [{ productHome: home }, { productFolder: product }]) {
    const server = await startServer({ ...options, appFolder: app, fillProcess: false, port: 0, log: () => {} });
    const prefix = 'productHome' in options ? '/products/example' : '';
    try {
      const routes = server.routes();
      expect(authorizationRouteViolations(routes, loginAssets)).toEqual([]);
      for (const required of ['/graphql', '/api/openapi.json', '/api/operations', '/api/logs', '/api/sources', '/api/events', '/render/diagram']) {
        expect(routes.map(route => route.path)).toContain(prefix + required);
      }
      for (const route of routes) {
        if (route.access !== 'authenticated') continue;
        const path = route.path.replace(/:product\b/g, 'example').replace(/:[\w]+|\*/g, 'fixture');
        const productPath = path.startsWith(prefix + '/') ? path.slice(prefix.length) : path;
        const isMachineRoute = /^\/(?:api|graphql|assets)(?:\/|$)/.test(productPath);
        for (const method of route.method === 'ALL' ? ['GET', 'POST', 'HEAD', 'OPTIONS'] : [route.method]) {
          const response = await fetch(server.url + path, {
            method, redirect: 'manual', headers: { accept: isMachineRoute ? 'text/html' : 'application/json' },
          });
          const address = method + ' ' + route.path;
          expect(response.status, address).toBe(401);
          expect(response.headers.get('content-type'), address).toStartWith('application/json');
          expect(response.headers.has('location'), address).toBe(false);
          await response.body?.cancel();
        }
      }
      const bearer = await fetch(server.url + prefix + '/', {
        redirect: 'manual', headers: { accept: 'text/html', authorization: 'Bearer invalid' },
      });
      expect(bearer.status).toBe(401);
      expect(bearer.headers.has('location')).toBe(false);
      expect(bearer.headers.get('content-type')).toStartWith('application/json');
      expect(await bearer.json()).toMatchObject({ error: { code: 'INVALID_TOKEN' } });
      expect((await fetch(server.url + '/login')).status).toBe(200);
      expect((await fetch(server.url + '/assets/login.js')).status).toBe(200);
      expect((await fetch(server.url + '/assets/wiki.js')).status).toBe(401);
      const health = await fetch(server.url + '/healthz');
      expect(health.status).toBe(204);
      expect(await health.text()).toBe('');
    } finally {
      await server.stop();
    }
  }
});

test('app files resolve paths with Windows separators and still reject parent segments', async () => {
  const root = mkdtempSync(join(tmpdir(), 'authorization-app-paths-'));
  try {
    const app = join(root, 'app');
    mkdirSync(join(app, 'assets'), { recursive: true });
    writeFileSync(join(app, 'assets', 'login.js'), '/* Sign-in fixture */');
    writeFileSync(join(app, 'secret.js'), '/* Not an app asset */');
    const assetPaths = ['/assets\\login.js', win32.normalize('/assets/login.js')];
    for (const pathname of assetPaths) {
      const response = serveAppAssets(app, pathname);
      expect(response?.status, pathname).toBe(200);
      expect(await response?.text(), pathname).toBe('/* Sign-in fixture */');
    }
    expect(serveAppAssets(app, '/assets/../secret.js')).toBeUndefined();
    expect(serveAppAssets(app, '/assets\\..\\secret.js')).toBeUndefined();
    const part = createWikiPart(
      () => { throw new Error('app files do not answer JSON'); },
      (status, error) => ({ response: Response.json(error, { status }), refusal: error.message }),
      { revision: () => 'fixture', subscribe: () => () => {} },
      app,
    );
    for (const pathname of assetPaths) {
      const handled = part.app(pathname);
      expect(handled?.response.status, pathname).toBe(200);
      expect(await handled?.response.text(), pathname).toBe('/* Sign-in fixture */');
    }
    expect(part.app('../secret.js')?.response.status).toBe(404);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
