import { browserFetch, browserSession } from './browser-session.js';
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { cpSync, mkdtempSync, mkdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, readFileSync, existsSync, readlinkSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { keepsProductEntry, type ServerOptions, type StartedServer } from '../src/server/http.js';
import { startPreparedServer as startClientServer, activateTestProduct } from './prepared-server.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { startDaemon, stopDaemon, daemonStatus, daemonCommand, isDaemonCommandLine, childReading, childReadings, ensureDaemon, startFailureWhy, answersAsDaemon, withStoppedDaemon, type SpawnedChild } from '../src/product/daemon.js';
import { spawnSync } from 'node:child_process';
import { createServer as netServer, type Socket as Sock } from 'node:net';

import { withStorePreparationOwner } from '../src/product/store-preparation.js';
import { writeFolderManifest } from './catalog-folder-fixture.js';
import { settingsEnvForProductsHome } from '../src/product/home.js';
import { readPluginsUnconfined, settingsPath } from '../src/knowledge/settings.js';
import { fillIsolation } from '../src/plugin/sandbox-probe.js';
import { madarchAgentsFolder } from '../src/fill/acp-probe.js';
import { postgresInstallFolder, POSTGRES_VERSION } from '../src/adapters/postgres-builds.js';
import { bwrapInstallFolder, BWRAP_VERSION } from '../src/plugin/bwrap-builds.js';

let endOwner: () => void;
let ownerDone: Promise<void>;
beforeEach(async () => {
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  const ending = new Promise<void>((resolve) => { endOwner = resolve; });
  ownerDone = withStorePreparationOwner(async () => { entered(); await ending; });
  await ready;
});
async function startServer(options: ServerOptions): Promise<StartedServer> {
  return await startClientServer({ fillProcess: false, ...options });
}

let root: string | undefined;
let server: StartedServer | undefined;
let daemonHome: string | undefined;
let daemonPid: number | undefined;
let previousAppDist: string | undefined;
let previousApp: string | undefined;
let previousMadarchHome: string | undefined;
let previousTools: string | undefined;

test.skipIf(process.platform === 'win32')('offline update refuses an orphan Fill with an equals-form aliased home', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-offline-upgrade-'));
  const home = join(realpathSync(root), 'products');
  const alias = join(root, 'linked products');
  mkdirSync(home);
  symlinkSync(home, alias, 'dir');
  const worker = Bun.spawn([process.execPath, '-e', 'console.log("ready"); await Bun.sleep(60000)', '--',
    '--role', 'fill', `--home=${alias}`], { stdout: 'pipe' });
  try {
    const ready = await worker.stdout.getReader().read();
    expect(new TextDecoder().decode(ready.value)).toContain('ready');
    expect(() => withStoppedDaemon(home, () => { throw new Error('unsafe update'); })).toThrow('stop the product and its Fill');
  } finally {
    worker.kill();
    await worker.exited;
  }
  let updated = false;
  withStoppedDaemon(home, () => { updated = true; });
  expect(updated).toBe(true);
});

function product(home: string, folder: string, id: string): void {
  const path = join(home, folder); mkdirSync(join(path, 'docs'), { recursive: true });
  writeFileSync(join(path, 'workspace.yaml'), `schemaVersion: 1\nid: ${id}\nname: ${folder}\n`);
  writeFileSync(join(path, 'docs', 'vision.md'), `# ${folder} vision\n`);
  mkdirSync(join(path, 'madarch'));
  writeFolderManifest(path, `kinds:
  document:
    source: graph
    origin: person
    key: [title]
    fields:
      - { name: title, type: text, producers: [fixture] }
      - { name: path, type: text, producers: [fixture] }
      - { name: markdown, type: text, producers: [fixture] }
      - name: anchors
        type: json
        producers: [fixture]
        schema:
          $schema: https://json-schema.org/draft/2020-12/schema
          type: object
          properties: {}
          additionalProperties: false
      - name: links
        type: json
        producers: [fixture]
        schema:
          $schema: https://json-schema.org/draft/2020-12/schema
          type: array
          items: false
          maxItems: 0
`);
  // A product folder is its own Git checkout; the files producer reads it into the graph.
  gitCommit(path);
}

/** Commits everything in a product folder, as a draft does. */
function gitCommit(folder: string): void {
  const git = (args: string[]): void => { const result = spawnSync('git', args, { cwd: folder, env: { ...process.env, GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' } }); if (result.status !== 0) throw new Error(new TextDecoder().decode(result.stderr)); };
  if (!existsSync(join(folder, '.git'))) git(['init', '--quiet', '--initial-branch=main']);
  git(['add', '-A']); git(['commit', '--quiet', '-m', 'the product']);
}

/** Publish the document producer's structured result; wiki requests never parse the file beside it. */
async function publishDocument(home: string, folder: string, markdown: string): Promise<void> {
  const product = join(home, folder);
  const read = readKinds(product);
  if (!read.present) throw new Error(`${product}/madarch/catalog.yaml:1: fixture manifest missing`);
  const contract = graphContractOf(read.manifest);
  const owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(product, knowledgeRootOf(home))), connectOnly: true });
  try {
    await owner.transaction('write', async (tx) => {
      await bindTestWriteCapability(tx, contract);
      await publishGraphDrafts(tx, contract, { vertices: [{ ...{ kind: 'document', key: { title: `${folder} vision` } }, producer: 'fixture', producerVersion: '1', values: { path: 'docs/vision.md', markdown, anchors: {}, links: [] } }], removals: [] });
    });
  } finally { await owner.close(); }
}
function appDist(rootFolder: string): string {
  const app = join(rootFolder, 'app'); mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'index.html'), '<!doctype html><script src="/assets/app.js"></script><link href="/assets/style.css" rel="stylesheet"><title>wiki</title>');
  mkdirSync(join(app, 'assets'));
  writeFileSync(join(app, 'assets', 'app.js'), 'ok');
  writeFileSync(join(app, 'assets', 'style.css'), 'body { font-family: var(--font-sans); }');
  return app;
}
/**
 * The app folder the daemon's own start reads (`MADARCH_APP`), holding the
 * built dist: with it a test's `madarch start` serves what is there and builds
 * nothing. Without it the start looks for the checkout's own `wiki/app`, where
 * a run that never built the app would build it — slow enough to cross a
 * test's own deadline on a machine that has no dist yet, which is how this
 * seam was found (CI run 39137149685, shard 2).
 */
function appFolderAround(dist: string, rootFolder: string): string {
  const folder = join(rootFolder, 'app-folder'); mkdirSync(folder, { recursive: true });
  cpSync(dist, join(folder, 'dist'), { recursive: true });
  writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'app', private: true, scripts: { build: 'true' } }, null, 2));
  return folder;
}
function freePort(): Promise<number> {
  return new Promise<number>((resolvePort) => { const listener = netServer(); listener.listen(0, '127.0.0.1', () => { const address = listener.address(); const port = typeof address === 'object' && address ? address.port : 0; listener.close(() => resolvePort(port)); }); });
}
afterEach(async () => {
  await server?.stop(); server = undefined;
  endOwner(); await ownerDone;
  if (daemonHome !== undefined) {
    stopDaemon({ home: daemonHome });
    if (daemonPid !== undefined) {
      let stillAlive = true;
      const deadline = Date.now() + 3000;
      while (stillAlive && Date.now() < deadline) {
        try { process.kill(daemonPid, 0); } catch { stillAlive = false; break; }
        await Bun.sleep(40);
      }
      if (stillAlive) throw new Error(`daemon test process ${daemonPid} is still alive after teardown for ${daemonHome}`);
    }
  }
  daemonHome = undefined; daemonPid = undefined;
  if (previousMadarchHome === undefined) delete process.env.MADARCH_HOME; else process.env.MADARCH_HOME = previousMadarchHome;
  if (previousTools === undefined) delete process.env.MADARCH_TOOLS; else process.env.MADARCH_TOOLS = previousTools;
  if (previousAppDist === undefined) delete process.env.MADARCH_APP_DIST; else process.env.MADARCH_APP_DIST = previousAppDist;
  if (previousApp === undefined) delete process.env.MADARCH_APP; else process.env.MADARCH_APP = previousApp;
  previousMadarchHome = undefined; previousTools = undefined; previousAppDist = undefined; previousApp = undefined;
  if (root) rmSync(root, { recursive: true, force: true }); root = undefined;
});

test('a product whose manifest did not move keeps the entry it was opened with, so the answers it built stand', () => {
  // The home's refresh runs whenever a request arrives more than five seconds after the last one, and
  // re-opening a product would drop the handler's answers — the Architecture bundle, the page set's
  // bodies — so only a moved manifest opens a product again (madarch-tzte.23.8). A product the home
  // holds no entry for, and a manifest that cannot be read, are opened.
  expect(keepsProductEntry(undefined, 1)).toBe(false);
  expect(keepsProductEntry({ manifest: 1 }, 1)).toBe(true);
  expect(keepsProductEntry({ manifest: 1 }, 2)).toBe(false);
  expect(keepsProductEntry({ manifest: 1 }, -1)).toBe(false);
});

test('the home keeps a product whose manifest did not move, and opens one whose manifest did', async () => {
  // The refresh re-reads the home whenever a request arrives more than five seconds after the last one.
  // Re-opening a product there would drop the answers its handler holds — the Architecture bundle, the
  // page set's bodies — so the entry is kept while the manifest it was opened from stands, and a moved
  // manifest is a new entry (madarch-tzte.23.8). A manifest whose bytes change under the same stamp is
  // what tells the two apart from outside, and a moved stamp is what a real edit looks like.
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-keeping-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  const manifest = join(home, 'alpha', 'workspace.yaml');
  const whole = new Date(Math.floor(statSync(manifest).mtimeMs));
  utimesSync(manifest, whole, whole);
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  // The name the home lists for a product is the one its kept entry was opened with (the products list is read from the entries).
  const nameOf = async (): Promise<string> => {
    const response = await browserFetch(`${server!.url}/api/products`);
    expect(response.status).toBe(200);
    return ((await response.json()) as { products: { name: string; folder: string }[] }).products.find((entry) => entry.folder === 'alpha')!.name;
  };
  expect(await nameOf()).toBe('alpha');
  // The bytes are another manifest from here on; the stamp the home keys the entry by is unchanged.
  writeFileSync(manifest, 'schemaVersion: 1\nid: alpha-id\nname: Alpha renamed\n');
  utimesSync(manifest, whole, whole);
  await Bun.sleep(5_200);
  expect(await nameOf()).toBe('alpha');
  // A manifest whose stamp moved is a product opened again, and its new name is served.
  writeFileSync(manifest, 'schemaVersion: 1\nid: alpha-id\nname: Alpha renamed\n');
  await Bun.sleep(5_200);
  expect(await nameOf()).toBe('Alpha renamed');
  // A newly published document opinion is read through the kept entry, from the graph, without a fill or a parser.
  await publishDocument(home, 'alpha', '# alpha vision\n\nThe saved body.\n');
  const page = await browserFetch(`${server.url}/products/alpha/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ allDocument(first: 10) { edges { node { label markdown } } } }' }) });
  expect(page.status).toBe(200);
  expect(JSON.stringify(await page.json())).toContain('The saved body.');
}, 40_000);

test('the authorized agents endpoint reports the selected standalone OMP version and source', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-agent-version-'));
  const home = join(root, 'products');
  const bin = join(root, 'bin');
  const adapter = join(bin, 'omp');
  mkdirSync(home);
  mkdirSync(bin);
  product(home, 'alpha', 'alpha-id');
  writeFileSync(adapter, '#!/bin/sh\n[ "$1" = --version ] || exit 2\nprintf "%s\\n" omp/19.5.1\n', { mode: 0o700 });
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0,
    env: { ...process.env, MADARCH_HOME: join(root, 'account'), PATH: `${bin}:${process.env.PATH ?? ''}` } });
  const signedFetch = await browserSession(server.url, home);
  const response = await signedFetch('/products/alpha/api/agents');
  expect(response.status).toBe(200);
  const body = await response.json() as { agents: { id: string }[] };
  expect(body.agents.find(({ id }) => id === 'omp')).toMatchObject({
    installed: true, where: adapter, foundIn: 'path', version: '19.5.1',
  });
});

test('a doubled slash under a product mount opens the same app address', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-slashes-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'sample', 'sample-id');
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  const normal = await browserFetch(`${server.url}/products/sample/`);
  const doubled = await browserFetch(`${server.url}/products/sample//`);
  expect(normal.status).toBe(200);
  expect(doubled.status).toBe(200);
  expect(await doubled.text()).toBe(await normal.text());
  const nested = await browserFetch(`${server.url}/products/sample//p/product-settings`);
  expect(nested.status).toBe(200);
  const unknown = await browserFetch(`${server.url}/products/sample//missing.example/unknown`);
  expect(unknown.status).toBe(404);
  const refusal = await unknown.json() as { message: string };
  expect(refusal.message).toContain('/missing.example/unknown');
  expect(refusal.message).toContain("the server offers the wiki's API and the app's routes");
});

test('a page-layer route under a product mount is no route, and the app answers its own addresses', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-kit-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'sample', 'sample-id');
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  expect((await browserFetch(`${server.url}/products/sample/kit`)).status).toBe(404);
  const response = await browserFetch(`${server.url}/products/sample/p/product-settings`);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toContain('text/html');
  expect(await response.text()).toContain('/products/sample/assets/');
});

test('products-home mode lists products and routes each wiki under its folder', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-home-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  product(home, 'beta', 'beta-id');
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  const index = await browserFetch(server.url, { redirect: 'manual' });
  expect(index.status).toBe(302);
  const first = await browserFetch(`${server.url}/products/alpha/api/product`);
  const second = await browserFetch(`${server.url}/products/beta/api/product`);
  expect((await first.json() as { id: string }).id).toBe('alpha-id');
  expect((await second.json() as { id: string }).id).toBe('beta-id');
  const appPage = await browserFetch(`${server.url}/products/alpha/`);
  expect(await appPage.text()).toContain('/products/alpha/assets/');
  const nestedPage = await browserFetch(`${server.url}/products/alpha/p/product-settings`);
  expect(await nestedPage.text()).toContain('/products/alpha/assets/');
  expect((await browserFetch(`${server.url}/products/alpha/assets/app.js`)).status).toBe(200);
  // The wiki's documents are read product-relative through the graph: the app adds its mount base itself.
  await publishDocument(home, 'alpha', '# alpha vision\n');
  const documents = await browserFetch(`${server.url}/products/alpha/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: '{ allDocument(first: 10) { edges { node { label path } } } }' }) });
  expect(documents.status).toBe(200);
  expect(JSON.stringify(await documents.json())).toContain('docs/vision.md');
});

test('the root opens a product directly: the only one, the last this browser opened, else the most recently changed', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-root-open-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  const only = await browserFetch(server.url, { redirect: 'manual' });
  expect(only.status).toBe(302);
  expect(only.headers.get('location')).toBe('/products/alpha/');
  // No page of products exists at the root or anywhere under it.
  const followed = await (await browserFetch(server.url)).text();
  expect(followed).not.toContain('product-card');
  expect(followed).not.toContain('<h1>Products</h1>');
  // A second product, changed later: the most recently changed one opens.
  product(home, 'beta', 'beta-id');
  await activateTestProduct(join(home, 'beta'), home);
  const later = new Date(Date.now() + 60_000);
  utimesSync(join(home, 'beta', 'workspace.yaml'), later, later);
  await Bun.sleep(5_200);
  const newest = await browserFetch(server.url, { redirect: 'manual' });
  expect(newest.headers.get('location')).toBe('/products/beta/');
  // A browser that opened alpha last is sent back to alpha: its page set the cookie.
  const opened = await browserFetch(`${server.url}/products/alpha/`);
  const cookie = (opened.headers.get('set-cookie') ?? '').split(';')[0]!;
  expect(cookie).toBe('madarch-last-product=alpha');
  const again = await browserFetch(server.url, { redirect: 'manual', headers: { cookie } });
  expect(again.headers.get('location')).toBe('/products/alpha/');
  // A cookie naming a product that is gone falls back to the most recently changed one.
  const gone = await browserFetch(server.url, { redirect: 'manual', headers: { cookie: 'madarch-last-product=vanished' } });
  expect(gone.headers.get('location')).toBe('/products/beta/');
}, 30_000);

test('a products home with no product says what to do at the root', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-root-empty-'));
  const home = join(root, 'products'); mkdirSync(home);
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  const page = await browserFetch(server.url, { redirect: 'manual' });
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('madarch init');
});
test('products-home mode refuses unknown products and paths the home does not hold', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-unknown-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  const unknown = await browserFetch(`${server.url}/products/unknown/`);
  expect(unknown.status).toBe(404);
  expect((await unknown.json() as { message: string }).message).toContain('unknown');
  const outside = await browserFetch(`${server.url}/nowhere`);
  expect(outside.status).toBe(404);
  expect((await outside.json() as { message: string }).message).toContain('products home');
  // A browser gets a page in its language that names the products with links (madarch-64o5.98), never the JSON.
  const page = await browserFetch(`${server.url}/products/unknown/`, { headers: { accept: 'text/html', 'accept-language': 'ru-RU,ru;q=0.9' } });
  expect(page.status).toBe(404);
  expect(page.headers.get('content-type')).toContain('text/html');
  const html = await page.text();
  expect(html).toContain('По этому адресу ничего не обслуживается');
  expect(html).toContain('href="/products/alpha/"');
  expect(html).not.toContain('{"');
  const nowhere = await browserFetch(`${server.url}/nowhere`, { headers: { accept: 'text/html' } });
  expect(nowhere.headers.get('content-type')).toContain('text/html');
  expect(await nowhere.text()).toContain('href="/products/alpha/"');
  // A path the product's own wiki does not serve is no JSON in a browser either.
  const inside = await browserFetch(`${server.url}/products/alpha/no-such-page`, { headers: { accept: 'text/html' } });
  expect(inside.headers.get('content-type')).toContain('text/html');
  expect(await inside.text()).toContain('href="/products/alpha/"');
});

test('products-home mode serves a product created after the server started', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-late-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  server = await startServer({ productHome: home, appFolder: appDist(root), port: 0 });
  expect((await browserFetch(`${server.url}/products/late/api/product`)).status).toBe(404);
  await Bun.sleep(10);
  product(home, 'late', 'late-id');
  const late = await browserFetch(`${server.url}/products/late/api/product`);
  expect((await late.json() as { id: string }).id).toBe('late-id');
  const listed = await browserFetch(`${server.url}/api/products`);
  expect(JSON.stringify(await listed.json())).toContain('"late"');
});

test('single-product foreground mode keeps wiki and API at root paths', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-root-'));
  const home = join(root, 'products'); mkdirSync(home); product(home, 'alpha', 'alpha-id');
  server = await startServer({ productFolder: join(home, 'alpha'), appFolder: appDist(root), port: 0 });
  const answer = await browserFetch(`${server.url}/api/product`);
  expect((await answer.json() as { id: string }).id).toBe('alpha-id');
});

test('daemon start reuses a live daemon, replaces a stale record, and stop clears the state', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-controls-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  const allocated = await freePort();
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  // A stale record whose pid belongs to no daemon: start replaces it without signaling anything.
  writeFileSync(join(home, '.madarch-daemon.json'), JSON.stringify({ pid: 2147483000, port: allocated, startedAt: 0, home, token: 'stale' }));
  const startResult = await startDaemon({ home, port: allocated });
  expect(startResult).toBe(0);
  daemonPid = (JSON.parse(readFileSync(join(home, '.madarch-daemon.json'), 'utf8')) as { pid: number }).pid;
  expect(daemonPid).toBeGreaterThan(0);
  if (process.platform === 'linux') expect(readlinkSync(`/proc/${daemonPid}/cwd`)).toBe(realpathSync(home));
  // A second start reuses the running daemon instead of starting another one,
  // and reports the address it reused.
  const second = spawnSync('bun', ['scripts/madarch.ts', 'start', '--home', home, '--port', String(allocated)], { encoding: 'utf8', env: process.env });
  expect(second.status).toBe(0);
  expect(second.stdout).toContain(`already running: http://127.0.0.1:${allocated} (pid `);
  const status = spawnSync('bun', ['scripts/madarch.ts', 'status', '--home', home], { encoding: 'utf8', env: process.env });
  expect(status.status).toBe(0);
  expect(status.stdout).toContain(`running: http://127.0.0.1:${allocated}`);
  expect(status.stdout).toContain(`pid: ${daemonPid}`);
  expect(status.stdout).toMatch(/uptime: \d+s/);
  expect(status.stdout).toContain('alpha');
  expect(stopDaemon({ home })).toBe(0);
  expect(existsSync(join(home, '.madarch-daemon.json'))).toBe(false);
  expect(daemonStatus({ home })).toBe(0);
});

test('a binary of another version ends the running background server and starts its own, saying so; a record from before versions were kept counts as another version', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-version-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  const allocated = await freePort();
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  const started = await ensureDaemon({ home, port: allocated, print: () => undefined });
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  daemonPid = started.pid;
  const record = join(home, '.madarch-daemon.json');
  expect((JSON.parse(readFileSync(record, 'utf8')) as { version?: string }).version).toBe('dev');
  // The same version is reused as before.
  const reused = await ensureDaemon({ home, port: allocated, print: () => undefined });
  expect(reused.ok && reused.reused).toBe(true);
  // Another version: the old server is ended and a new one runs on the same port, and the answer says so.
  const state = JSON.parse(readFileSync(record, 'utf8')) as Record<string, unknown>;
  writeFileSync(record, JSON.stringify({ ...state, version: '0.2.0' }));
  const replaced = await ensureDaemon({ home, port: allocated, print: () => undefined });
  expect(replaced.ok).toBe(true);
  if (!replaced.ok) return;
  expect(replaced.reused).toBe(false);
  expect(replaced.pid).not.toBe(started.pid);
  expect(replaced.port).toBe(allocated);
  expect(replaced.note).toBe(`stopped the background server of madarch 0.2.0 (pid ${started.pid}); starting the one of madarch dev`);
  daemonPid = replaced.pid;
  expect(() => process.kill(started.pid, 0)).toThrow();
  // A record that names no version is the server of an earlier madarch.
  const kept = JSON.parse(readFileSync(record, 'utf8')) as Record<string, unknown>;
  delete kept['version'];
  writeFileSync(record, JSON.stringify(kept));
  const again = await ensureDaemon({ home, port: allocated, print: () => undefined });
  expect(again.ok && again.note).toContain('stopped the background server of an older madarch');
  if (again.ok) daemonPid = again.pid;
}, 60_000);

test('daemon start treats --port 0 as a free port, records the real one, and status reports it', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-port0-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  expect(await startDaemon({ home, port: 0 })).toBe(0);
  const state = JSON.parse(readFileSync(join(home, '.madarch-daemon.json'), 'utf8')) as { pid: number; port: number };
  // The requirement's words: on port 4180 unless another free port is
  // explicitly named. The state names a port the machine actually serves,
  // never 0, and it answers the same address the status prints.
  expect(state.port).toBeGreaterThan(0);
  expect(state.pid).toBeGreaterThan(0);
  daemonPid = state.pid;
  const token = (JSON.parse(readFileSync(join(home, '.madarch-daemon.json'), 'utf8')) as { token: string }).token;
  const progressFile = join(home, `.madarch-daemon-start-${token}.json`);
  expect(existsSync(progressFile)).toBe(false);
  writeFileSync(progressFile, JSON.stringify({ phase: 'databases', since: Date.now() - 6000 }));
  const starting = spawnSync('bun', ['scripts/madarch.ts', 'status', '--home', home], { encoding: 'utf8', env: process.env });
  expect(starting.status).toBe(0);
  const waitingSeconds = starting.stdout.match(/^starting: databases \((\d+) s\)$/m)?.[1];
  expect(Number(waitingSeconds)).toBeGreaterThanOrEqual(6);
  expect(starting.stdout).not.toContain('running:');
  rmSync(progressFile);
  const status = spawnSync('bun', ['scripts/madarch.ts', 'status', '--home', home], { encoding: 'utf8', env: process.env });
  expect(status.status).toBe(0);
  expect(status.stdout).toContain(`running: http://127.0.0.1:${state.port}`);
  const signedFetch = await browserSession(`http://127.0.0.1:${state.port}`, home);
  const answer = await signedFetch('/products/alpha/api/product');
  expect((await answer.json() as { id: string }).id).toBe('alpha-id');
  expect(stopDaemon({ home })).toBe(0);
  expect(existsSync(join(home, '.madarch-daemon.json'))).toBe(false);
});

test('the daemon of --home reads and writes the settings beside that home, never the account madarch home', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-settings-home-'));
  const account = join(root, 'account'); mkdirSync(account, { recursive: true });
  writeFileSync(join(account, 'settings.json'), `${JSON.stringify({ pluginsUnconfined: false }, null, 2)}\n`);
  const home = join(root, 'stand', 'products'); mkdirSync(home, { recursive: true });
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = account;
  // On a real machine MADARCH_TOOLS is unset; the test preload's install cache must not hide where tools come from.
  previousTools = process.env.MADARCH_TOOLS;
  delete process.env.MADARCH_TOOLS;
  daemonHome = home;
  const allocated = await freePort();
  const started = await ensureDaemon({ home, port: allocated, print: () => undefined });
  expect(started.ok).toBe(true);
  if (!started.ok) return;
  daemonPid = started.pid;
  const signedFetch = await browserSession(`http://127.0.0.1:${started.port}`, home);
  let read = await signedFetch('/products/alpha/api/settings');
  let readBody = await read.text();
  // Publication runs in the background after the listener answers; a slow runner may take many seconds.
  for (let attempt = 0; read.status === 503 && attempt < 600; attempt++) {
    if ((JSON.parse(readBody) as { publication?: string }).publication !== 'pending') break;
    await Bun.sleep(50);
    read = await signedFetch('/products/alpha/api/settings');
    readBody = await read.text();
  }
  expect(read.status, readBody).toBe(200);
  const before = JSON.parse(readBody) as { pluginsUnconfined: boolean | null };
  // The account home says false; the products home has no answer, so the API must answer null.
  expect(before.pluginsUnconfined).toBeNull();
  const wrote = await signedFetch('/products/alpha/api/settings', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pluginsUnconfined: true }),
  });
  expect(wrote.status).toBe(200);
  expect((await wrote.json() as { pluginsUnconfined: boolean }).pluginsUnconfined).toBe(true);
  expect(JSON.parse(readFileSync(join(root, 'stand', 'settings.json'), 'utf8'))).toMatchObject({ pluginsUnconfined: true });
  expect(JSON.parse(readFileSync(join(account, 'settings.json'), 'utf8'))).toMatchObject({ pluginsUnconfined: false });
  // Tools and agents stay in the account's madarch home; only settings move beside the products home.
  const agentsRead = await signedFetch('/products/alpha/api/agents');
  expect(agentsRead.status).toBe(200);
  const agentsBody = await agentsRead.json() as { agents: { id: string; install: { kind: string; folder?: string } | null }[] };
  const npmOffers = agentsBody.agents.filter((offer) => offer.install?.kind === 'npm');
  expect(npmOffers.length).toBeGreaterThan(0);
  for (const offer of npmOffers) expect(offer.install?.folder?.startsWith(`${join(account, 'agents')}/`)).toBe(true);
  const fillEnv: NodeJS.ProcessEnv = { ...process.env, MADARCH_HOME: account, HOME: root, MADARCH_PLUGIN_CGROUP: join(root, 'missing-cgroup') };
  delete fillEnv.MADARCH_PLUGIN_SANDBOX;
  delete fillEnv.MADARCH_TOOLS;
  expect(madarchAgentsFolder(fillEnv)).toBe(join(account, 'agents'));
  expect(postgresInstallFolder(fillEnv)).toBe(join(account, 'tools', 'postgresql', POSTGRES_VERSION));
  expect(bwrapInstallFolder(fillEnv)).toBe(join(account, 'tools', 'bubblewrap', BWRAP_VERSION));
  const settingsEnv = settingsEnvForProductsHome(home, fillEnv);
  expect(settingsPath(settingsEnv)).toBe(join(root, 'stand', 'settings.json'));
  expect(readPluginsUnconfined(settingsEnv)).toBe(true);
  await expect(fillIsolation(fillEnv, settingsEnv)).resolves.toEqual({ unconfined: true });
  expect(stopDaemon({ home })).toBe(0);
}, 90_000);

test('another HTTP server on the picked port is no readiness: only the child\'s own proof counts (madarch-64o5.80)', async () => {
  // The pid and the token prove the child exists, not that it answers on the port: a foreign HTTP server that took the
  // port answers any 2xx, and the start must not read that as its own server being up.
  const { createServer } = await import('node:http');
  const foreign = createServer((request, response) => {
    if (request.url?.startsWith('/api/daemon')) { response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify({ proof: 'forged' })); return; }
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end('<!doctype html><title>not madarch</title>');
  });
  const port = await freePort();
  await new Promise<void>((listening, failed) => { foreign.once('error', failed); foreign.listen(port, '127.0.0.1', () => listening()); });
  try {
    expect(await answersAsDaemon(port, 'the-child-token')).toBe(false);
  } finally {
    await new Promise<void>((closed) => foreign.close(() => closed()));
  }
});

test('a start that asked for a free port picks again when another process takes the one it picked', async () => {
  // A free port is free only for the moment it is picked: another process can
  // take it before the child binds it, and the child then ends with its address
  // refused (madarch-64o5.80). This test holds the port the start picks and lets
  // the start's own look answer "free" once, so the child that tries to bind the
  // held port is the one that fails, as in the run this task came from; the start
  // must pick another free port and report the one it really took.
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-port-race-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  const takenPort = await freePort();
  const holder = netServer();
  // Every connection the holder is given, so its close does not wait for one.
  const held: Sock[] = [];
  holder.on('connection', (sock) => held.push(sock));
  await new Promise<void>((listening, failed) => { holder.once('error', failed); holder.listen(takenPort, '127.0.0.1', () => listening()); });
  const picks: number[] = [];
  let blind = true;
  try {
    const started = await ensureDaemon({
      home,
      port: 0,
      print: () => undefined,
      // The first pick is the port another process holds; every later one is the
      // real free-port pick, as a second attempt at the start sees it.
      pickPort: async () => { const port = picks.length === 0 ? takenPort : await freePort(); picks.push(port); return port; },
      // The port is free between the pick and the child's bind, and another
      // process takes it there: the look before the spawn answers "free" for the
      // held port once, and every look after it tells the truth.
      addressHeld: async (port) => { if (port === takenPort && blind) { blind = false; return false; } return port === takenPort; },
    });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    daemonPid = started.pid;
    expect(picks).toHaveLength(2);
    expect(started.requestedPort).toBe(0);
    expect(started.port).not.toBe(takenPort);
    // The child that lost the port said so in the log the start keeps.
    expect(readFileSync(join(home, '.madarch-daemon.log'), 'utf8')).toContain(String(takenPort));
    const state = JSON.parse(readFileSync(join(home, '.madarch-daemon.json'), 'utf8')) as { pid: number; port: number };
    expect(state.port).toBe(started.port);
    // Status reports the address the server really holds, never the one the race lost.
    const status = spawnSync('bun', ['scripts/madarch.ts', 'status', '--home', home], { encoding: 'utf8', env: process.env });
    expect(status.status).toBe(0);
    expect(status.stdout).toContain(`running: http://127.0.0.1:${started.port}`);
    const signedFetch = await browserSession(`http://127.0.0.1:${started.port}`, home);
    const answer = await signedFetch('/products/alpha/api/product');
    expect((await answer.json() as { id: string }).id).toBe('alpha-id');
    expect(stopDaemon({ home })).toBe(0);
  } finally {
    // The start's readiness probe connected to this listener and was cut off by
    // its own end; a close waits for the connections it kept, so they are ended here.
    for (const sock of held) sock.destroy();
    await new Promise<void>((closed) => holder.close(() => closed()));
  }
}, 60_000);

test("a start goes on through the read of a child that has not exec'd yet", async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-preexec-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  const allocated = await freePort();
  // The window between a spawn and the child's exec, put under the start's own
  // first read on purpose: no machine can be made to lose that race to order,
  // and the read is exactly what the kernel answers in it — the parent's own
  // command line (`childReading`). CI run 46865274 shard 2 lost the race for
  // real and failed the start on this read.
  const own = childReadings.ownArgs();
  let preExecReads = 0;
  let execReads = 0;
  let readPid: number | undefined;
  let reads = 0;
  const started = await ensureDaemon({
    home,
    port: allocated,
    readings: {
      ownArgs: () => own,
      exists: (pid) => childReadings.exists(pid),
      args: (pid) => {
        readPid = pid;
        reads++;
        // The two readings the kernel gives for a child in this window, in
        // the order it gives them: the fork's copy of this process's own line,
        // then the empty command line of the exec taking over its address
        // space (`childReading`).
        if (reads === 1) { preExecReads++; return own; }
        if (reads === 2) { execReads++; return ''; }
        return childReadings.args(pid);
      },
    },
  });
  if (!started.ok) throw new Error(`the start failed on the pre-exec read: ${started.message}`);
  // Both reads really were that window, and the start read them as a child on
  // its way to the daemon and went on waiting for it.
  expect(preExecReads).toBe(1);
  expect(execReads).toBe(1);
  expect(readPid).toBe(started.pid);
  daemonPid = started.pid;
  expect(started.reused).toBeFalse();
  expect(started.port).toBe(allocated);
  const signedFetch = await browserSession(`http://127.0.0.1:${allocated}`, home);
  const answer = await signedFetch('/products/alpha/api/product');
  expect((await answer.json() as { id: string }).id).toBe('alpha-id');
  expect(stopDaemon({ home })).toBe(0);
});

test('a start still refuses a child whose command line is another program, and ends it', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-foreign-read-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  const allocated = await freePort();
  // A pid whose read names another program: a recycled process id, or a child
  // that exec'd into something this record did not start. It is never trusted,
  // and the start fails at once naming what it read.
  let refusedPid: number | undefined;
  let reads = 0;
  const started = await ensureDaemon({
    home,
    port: allocated,
    readings: {
      ownArgs: () => childReadings.ownArgs(),
      exists: (pid) => childReadings.exists(pid),
      args: (pid) => { refusedPid = pid; return reads++ === 0 ? 'sleep 4711' : childReadings.args(pid); },
    },
  });
  if (started.ok) throw new Error(`the start trusted another program's command line and served pid ${started.pid} from it`);
  // The teardown guard owns the pid from here, so a failure above still ends
  // the child this start spawned instead of leaving it serving the home.
  daemonPid = refusedPid!;
  expect(started.message).toContain('was not the daemon of this record; its command line read "sleep 4711"');
  expect(started.message.split(join(home, '.madarch-daemon.log'))).toHaveLength(2);
  expect(started.message).toContain(join(home, '.madarch-daemon.log'));
  expect(existsSync(join(home, '.madarch-daemon.json'))).toBe(false);
  // The child the start had spawned is ended with it, not left serving the
  // home with no record of it.
  const spawned = refusedPid!;
  let alive = true;
  const deadline = Date.now() + 3000;
  while (alive && Date.now() < deadline) {
    try { process.kill(spawned, 0); } catch { alive = false; break; }
    await Bun.sleep(40);
  }
  expect(alive).toBeFalse();
});

test('daemon stop on a home with nothing to stop reports not running and never creates the home', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-stop-absent-'));
  const absent = join(root, 'absent');
  expect(stopDaemon({ home: absent })).toBe(0);
  expect(existsSync(absent)).toBe(false);
  writeFileSync(join(root, 'plain'), 'a file, not a folder\n');
  expect(stopDaemon({ home: join(root, 'plain') })).toBe(0);
});

test('a record whose pid is a live process that is not this daemon is never stopped', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-foreign-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  // A live process whose command line merely holds the daemon's own word: it
  // is not the child this home started, so the record is stale and the
  // process is never signalled.
  const script = join(root, 'foreign.ts');
  writeFileSync(script, 'await Bun.sleep(60_000);\n');
  const foreign = Bun.spawn([process.execPath, script, 'daemon-serve'], { stdio: ['ignore', 'ignore', 'ignore'] });
  try {
    writeFileSync(join(home, '.madarch-daemon.json'), JSON.stringify({ pid: foreign.pid, port: 1, startedAt: 0, home, token: 'not-ours' }));
    expect(daemonStatus({ home })).toBe(0);
    // A status reports what it read and takes no record away while the process
    // it names exists: that process may be a daemon that has not exec'd yet,
    // whose command line still reads its starter's (`childReading`), and
    // clearing the record would leave the server it started unfindable.
    expect(existsSync(join(home, '.madarch-daemon.json'))).toBeTrue();
    expect(stopDaemon({ home })).toBe(0);
    expect(existsSync(join(home, '.madarch-daemon.json'))).toBe(false);
    // A record whose process is really gone does go with the status read.
    writeFileSync(join(home, '.madarch-daemon.json'), JSON.stringify({ pid: 2147483000, port: 1, startedAt: 0, home, token: 'stale' }));
    writeFileSync(join(home, '.madarch-daemon-start-stale.json'), JSON.stringify({ phase: 'sandbox', since: 0 }));
    const staleStatus = spawnSync('bun', ['scripts/madarch.ts', 'status', '--home', home], { encoding: 'utf8', env: process.env });
    expect(staleStatus.stdout.trim()).toBe('not running');
    expect(daemonStatus({ home })).toBe(0);
    expect(existsSync(join(home, '.madarch-daemon.json'))).toBeFalse();
    let alive = true;
    try { process.kill(foreign.pid, 0); } catch { alive = false; }
    expect(alive).toBeTrue();
  } finally { foreign.kill(); }
});

test('a failed start says which reading of the child it saw, and claims no check it did not make', () => {
  const seen = (reading: SpawnedChild, args: string | undefined) => ({ reading, args });
  const daemonLine = 'bun /opt/madarch/scripts/madarch.ts daemon-serve --home /tmp/products --port 43137';
  const never = { answered: false, tokenMissed: false };
  // The child had ended: the wait stopped on that read.
  expect(startFailureWhy(1234, 43137, seen('ended', undefined), never)).toBe('the process it started (pid 1234) had already ended');
  // Another program holds the pid: the message names the line it read.
  expect(startFailureWhy(1234, 43137, seen('foreign', 'sleep 4711'), never)).toBe('the process it started (pid 1234) was not the daemon of this record; its command line read "sleep 4711"');
  // It answered the port and then ended, which is not the same failure.
  expect(startFailureWhy(1234, 43137, seen('daemon', daemonLine), { answered: true, tokenMissed: false })).toBe('the process it started (pid 1234) answered on port 43137 and then ended');
  // The daemon's own line without this record's token: another server, and the
  // token is what says so — the claim is made only where the token was read.
  expect(startFailureWhy(1234, 43137, seen('daemon', daemonLine), { answered: false, tokenMissed: true })).toContain("does not show this record's token");
  // This record's daemon, which never answered.
  expect(startFailureWhy(1234, 43137, seen('daemon', daemonLine), never)).toContain('did not answer on port 43137 within 120s');
  // Still starting when the wait ran out: the reading is named, and no token
  // check that was never made is claimed for it.
  const starting = startFailureWhy(1234, 43137, seen('starting', ''), never);
  expect(starting).toContain('was still starting after 120s');
  expect(starting).toContain('its command line read ""');
  expect(starting).not.toContain('token');
  expect(startFailureWhy(1234, 43137, seen('starting', undefined), never)).toContain('its command line read nothing');
});

test('a start stops at once when the child it spawned is already ended', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-ended-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  const allocated = await freePort();
  // A pid no process holds: what a child that has ended and been reaped reads
  // as, and the reading that is asked first — the command line of a pid that is
  // not there is never read at all.
  let endedPid: number | undefined;
  const started = await ensureDaemon({
    home,
    port: allocated,
    readings: {
      ownArgs: () => childReadings.ownArgs(),
      args: (pid) => { endedPid = pid; return childReadings.args(pid); },
      exists: (pid) => { endedPid = pid; return false; },
    },
  });
  if (started.ok) throw new Error(`the start served a home from a pid no process holds (pid ${started.pid})`);
  daemonPid = endedPid!;
  expect(started.message).toContain(`the process it started (pid ${endedPid}) had already ended`);
  expect(started.message).toContain(join(home, '.madarch-daemon.log'));
  expect(existsSync(join(home, '.madarch-daemon.json'))).toBe(false);
});

test("a child that has not exec'd yet reads as still starting, never as another program", () => {
  const state = { home: '/tmp/products', port: 43137 };
  // The kernel answers the parent's own argv for a fork until the child's exec
  // lands: exactly the line CI run 46865274 shard 2 read out of the pid
  // `madarch init` had just spawned (`bun test test/ --shard=2/5 …`), and the
  // start failed on it.
  const own = 'bun test test/ --shard=2/5';
  expect(childReading(own, own, state)).toBe('starting');
  // A platform that has not listed the process yet — Windows lists one a
  // moment after it starts — answers nothing, and that is the same window.
  expect(childReading(undefined, own, state)).toBe('starting');
  // So is the empty command line the exec itself gives: measured on the pod,
  // the read answers 0 bytes for the microseconds the exec takes over the
  // child's address space (15 of 40 spawns in a tight sampling loop).
  expect(childReading('', own, state)).toBe('starting');
  // A parent that is itself a daemon does not make the fork's copy a daemon
  // either: the read is this process's own line first, whatever it says.
  const daemonLine = 'bun /opt/madarch/scripts/madarch.ts daemon-serve --home /tmp/products --port 43137';
  expect(childReading(daemonLine, daemonLine, state)).toBe('starting');
  // The daemon's own line is the daemon of this record; every other program is
  // foreign, so a record whose pid another program holds is stale.
  expect(childReading(daemonLine, own, state)).toBe('daemon');
  expect(childReading('sleep daemon-serve 60', own, state)).toBe('foreign');
  expect(childReading('bun /opt/madarch/scripts/madarch.ts daemon-serve --home /tmp/other --port 43137', own, state)).toBe('foreign');
});

test("the daemon's own command line is recognised on every platform's shape", () => {
  const state = { home: '/tmp/products', port: 43137 };
  // What the command starts: bun with the checkout's entry, and the compiled
  // binary started again, on Windows and on Unix alike.
  expect(isDaemonCommandLine('bun /opt/madarch/scripts/madarch.ts daemon-serve --home /tmp/products --port 43137', state)).toBeTrue();
  expect(isDaemonCommandLine('/tmp/dist/madarch-linux-x64 daemon-serve --home /tmp/products --port 43137', state)).toBeTrue();
  expect(isDaemonCommandLine('"C:\\Program Files\\madarch\\madarch.exe" daemon-serve --home /tmp/products --port 43137', state)).toBeTrue();
  // Everything else is another program: no daemon word, another home, another
  // port, or a plain command of the same binary.
  expect(isDaemonCommandLine('sleep daemon-serve 60', state)).toBeFalse();
  expect(isDaemonCommandLine('bun /opt/madarch/scripts/madarch.ts daemon-serve --home /tmp/other --port 43137', state)).toBeFalse();
  expect(isDaemonCommandLine('bun /opt/madarch/scripts/madarch.ts daemon-serve --home /tmp/products --port 4180', state)).toBeFalse();
  expect(isDaemonCommandLine('/tmp/dist/madarch-linux-x64 status --home /tmp/products', state)).toBeFalse();
});

test("the daemon child is the checkout's script, and the binary itself from a bundle", () => {
  const words = ['daemon-serve', '--home', '/tmp/products', '--port', '43137'];
  // A released binary's own facts: it carries embedded files (the wiki app and
  // the version), its module URL names the bundle, and the script path it
  // derives answers no file. Any one of the three starts the program itself.
  const fromLinuxBundle = daemonCommand('/tmp/products', 43137, { moduleUrl: 'file:///$bunfs/root/madarch-linux-x64', scriptPath: '/scripts/madarch.ts', scriptExists: () => false });
  expect(fromLinuxBundle.command).toBe(process.execPath);
  expect(fromLinuxBundle.args).toEqual(words);
  const fromWindowsBundle = daemonCommand('/tmp/products', 43137, { moduleUrl: 'file:///B:/~BUN/root/madarch-windows-x64.exe', scriptPath: 'B:\\scripts\\madarch.ts', scriptExists: () => false });
  expect(fromWindowsBundle.command).toBe(process.execPath);
  expect(fromWindowsBundle.args).toEqual(words);
  // A Windows machine that happens to hold that path on its B: drive is still
  // a bundle: the embedded files and the marker decide it, file or no file.
  const windowsWithTheFile = daemonCommand('/tmp/products', 43137, { moduleUrl: 'file:///B:/~BUN/root/madarch-windows-x64.exe', scriptPath: 'B:\\scripts\\madarch.ts', scriptExists: () => true, embeddedFiles: [] });
  expect(windowsWithTheFile.command).toBe(process.execPath);
  // And the run CI failed on: a test process under a shard, whose module URL is
  // its own real file, which embeds nothing, and whose script is there. Bun.main
  // is not consulted: in a test run it names the test file, and in the shard it
  // named something else again.
  const fromTestRun = daemonCommand('/tmp/products', 43137, { moduleUrl: 'file:///opt/madarch/test/thing.test.ts', scriptPath: '/opt/madarch/scripts/madarch.ts', scriptExists: () => true, embeddedFiles: [] });
  expect(fromTestRun.command).toBe('bun');
  expect(fromTestRun.args).toEqual(['/opt/madarch/scripts/madarch.ts', ...words]);
  // Run from a checkout, the script is there and bun is what runs it.
  const fromCheckout = daemonCommand('/tmp/products', 43137, { moduleUrl: 'file:///opt/madarch/src/product/daemon.ts', scriptPath: '/opt/madarch/scripts/madarch.ts', scriptExists: () => true, embeddedFiles: [] });
  expect(fromCheckout.command).toBe('bun');
  expect(fromCheckout.args).toEqual(['/opt/madarch/scripts/madarch.ts', ...words]);
});

test('daemon start refuses a port another process holds', async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-daemon-port-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  previousAppDist = process.env.MADARCH_APP_DIST;
  previousApp = process.env.MADARCH_APP;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  previousMadarchHome = process.env.MADARCH_HOME;
  process.env.MADARCH_HOME = root;
  daemonHome = home;
  const holder = netServer(); holder.listen(0, '127.0.0.1');
  await new Promise<void>((resolveHeld) => holder.once('listening', resolveHeld));
  const held = (holder.address() as { port: number }).port;
  try {
    const refused = await startDaemon({ home, port: held });
    expect(refused).toBe(1);
    expect(existsSync(join(home, '.madarch-daemon.json'))).toBe(false);
  } finally { await new Promise<void>((resolveClose) => holder.close(() => resolveClose())); }
});

/**
 * The address a start binds is its own flag (ALX-3301, R4): a server asked for another loopback address answers there
 * and names that address, a bind beyond loopback logs when it uses HTTP, and a request
 * for another address while one runs is reported rather than ignored.
 */
test('a start binds the address it is given, names it, and warns when it answers the network', async () => {
  const root = mkdtempSync(join(tmpdir(), 'madarch-daemon-address-'));
  const home = join(root, 'products'); mkdirSync(home);
  product(home, 'alpha', 'alpha-id');
  const previous = { home: process.env.MADARCH_HOME, dist: process.env.MADARCH_APP_DIST, app: process.env.MADARCH_APP };
  process.env.MADARCH_HOME = root;
  process.env.MADARCH_APP_DIST = appDist(root);
  process.env.MADARCH_APP = appFolderAround(process.env.MADARCH_APP_DIST, root);
  try {
    // Another loopback address: the record, the URL and the answer all name it, and nothing warns about the network.
    const printed: string[] = [];
    const logged = console.log;
    console.log = (line: unknown) => { printed.push(String(line)); };
    let code: number;
    try { code = await startDaemon({ home, port: await freePort(), host: '127.0.0.2' }); } finally { console.log = logged; }
    expect(code).toBe(0);
    const state = JSON.parse(readFileSync(join(home, '.madarch-daemon.json'), 'utf8')) as { host?: string; port: number };
    expect(state.host).toBe('127.0.0.2');
    const started = printed.find((line) => line.startsWith('started: ')) ?? '';
    expect(started).toContain(`http://127.0.0.2:${String(state.port)}`);
    expect(readFileSync(join(home, '.madarch-daemon.log'), 'utf8')).not.toContain('listening on the network without HTTPS');
    // The start itself proves the answer: it returned only after the child answered the daemon's own proof of a fresh
    // nonce over HTTP at that address (madarch-64o5.80), and no other server can answer that proof.
    // Asking the running home for another address is said plainly, and the running server keeps its own.
    const again: string[] = [];
    console.log = (line: unknown) => { again.push(String(line)); };
    try { code = await startDaemon({ home, port: state.port, host: '127.0.0.1' }); } finally { console.log = logged; }
    expect(code).toBe(0);
    expect(again.some((line) => line.includes('keeps the address 127.0.0.2'))).toBe(true);
    stopDaemon({ home });
    // A network listener reports HTTP in its startup log.
    code = await startDaemon({ home, port: await freePort(), host: '0.0.0.0' });
    expect(code).toBe(0);
    expect(readFileSync(join(home, '.madarch-daemon.log'), 'utf8')).toContain('listening on the network without HTTPS');
  } finally {
    stopDaemon({ home });
    if (previous.home === undefined) delete process.env.MADARCH_HOME; else process.env.MADARCH_HOME = previous.home;
    if (previous.dist === undefined) delete process.env.MADARCH_APP_DIST; else process.env.MADARCH_APP_DIST = previous.dist;
    if (previous.app === undefined) delete process.env.MADARCH_APP; else process.env.MADARCH_APP = previous.app;
    rmSync(root, { recursive: true, force: true });
  }
}, 120_000);
