/**
 * Two api instances and two fill instances against one store (madarch-8bdc.9, the owner's separation of roles): the api
 * roles serve the pages and the press and read the store directly, the fill roles take the pressed job from the store's
 * queue, and the queue hands each job to exactly one of them. Every unit of the fill is published once, and both api
 * instances answer pages from what the fill wrote.
 */
import { browserFetch, startBrowserServer as startServer } from './browser-session.js';
import { useFixturePlugins } from './enabled-plugins-fixture.js';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { requestStorePreparation, withStorePreparationOwner } from '../src/product/store-preparation.js';
import { fixtureGraphContract as readPinnedGraphContract } from './fill-publication-fixture.js';
import { type StartedServer } from '../src/server/http.js';
import { commitProduct, generateTrainingRepository, makeProduct } from './knowledge-fixture.js';
import { createTestDatabaseOwner } from './test-database.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { readRunUnits, edgeRowsIn, readRecordsIn } from '../src/graph/fill-state.js';

const skip = process.env['MADARCH_SKIP_PERF'] === '1';

/** A valid UUID no record of the fixture holds: `entity(id:)` answers it `null`, a key is another root (`entityByKey`). */
const ABSENT_UID = '00000000-0000-4000-8000-00000000dead';

let endOwner!: () => void;
let ownerDone: Promise<void>;
let work: string;
let storeRoot: string;
let api: StartedServer[] = [];
let fills: ReturnType<typeof Bun.spawn>[] = [];

beforeAll(async () => {
  if (skip) return;
  work = mkdtempSync(join(tmpdir(), 'madarch-roles-'));
  const repository = generateTrainingRepository(join(work, 'training'));
  const home = join(work, 'home');
  mkdirSync(home);
  const product = makeProduct(home, 'shop', repository, 'training');
  useFixturePlugins(product, ['disk', 'git']);
  commitProduct(product, 'Declare the queue ownership fixture plugins');
  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>app</title><div id="root"></div>');
  storeRoot = join(work, 'store');
  let entered!: () => void;
  const ready = new Promise<void>((resolve) => { entered = resolve; });
  const ending = new Promise<void>((resolve) => { endOwner = resolve; });
  ownerDone = withStorePreparationOwner(async () => {
    await requestStorePreparation(storeDatabasePath(productStoreFolder(product, storeRoot)), await readPinnedGraphContract(product));
    entered(); await ending;
  });
  await Promise.race([ready, ownerDone]);
  // Two api instances: neither fills in its own process.
  for (let instance = 1; instance <= 2; instance += 1) {
    api.push(await startServer({ productHome: home, appFolder: app, port: 0, knowledgeRoot: storeRoot, fillProcess: false, log: () => undefined, errorLog: () => undefined }));
  }
  // Two fill instances: the same binary, the same products home and the same knowledge root, as two machines of a server run.
  const script = join(import.meta.dir, '..', 'scripts', 'madarch.ts');
  for (let instance = 1; instance <= 2; instance += 1) {
    fills.push(Bun.spawn([process.execPath, script, '--role', 'fill', '--home', home], {
      env: { ...process.env, MADARCH_KNOWLEDGE_ROOT: storeRoot },
      stdin: 'ignore', stdout: 'ignore', stderr: 'inherit',
    }));
  }
}, 120_000);

afterAll(async () => {
  if (skip) return;
  for (const child of fills) { try { child.kill(); } catch { /* already gone */ } }
  // The children first, waited for, then the servers: a fill role killed with its store still open leaves the store's
  // PostgreSQL server running, and the server that closes after it is the one that stops it (madarch-8bdc.12). The store
  // a child left behind is stopped here too, so the file leaves nothing behind when it passes or fails.
  await Promise.all(fills.map(async (child) => await child.exited.catch(() => undefined)));
  for (const instance of api) await instance.stop().catch(() => undefined);
  endOwner?.(); await ownerDone;
  for (const pid of postmastersUnder(storeRoot)) { try { process.kill(pid, 'SIGTERM'); } catch { /* gone */ } }
  fills = [];
  api = [];
  rmSync(work, { recursive: true, force: true });
}, 120_000);

/** The pid of every PostgreSQL server a store under `root` left running, from the `postmaster.pid` each keeps. */
function postmastersUnder(root: string): number[] {
  const found: number[] = [];
  const walk = (folder: string): void => {
    let names: string[];
    try { names = readdirSync(folder); } catch { return; }
    for (const name of names) {
      const path = join(folder, name);
      if (name === 'postmaster.pid') {
        try {
          const pid = Number(readFileSync(path, 'utf8').split('\n')[0]?.trim());
          if (Number.isInteger(pid) && pid > 1) found.push(pid);
        } catch { /* gone between the listing and the read */ }
        continue;
      }
      if (name === 'pgdata' || name === 'graph' || name === 'read' || folder === root) walk(path);
    }
  };
  walk(root);
  return found;
}

describe.skipIf(skip)('two api and two fill instances against one store', () => {
  test('one press fills the product once, every unit publishes once, and both api instances answer from it', async () => {
    const base = (instance: StartedServer): string => `${instance.url}/products/shop`;
    /** One GraphQL operation against one api instance, as a page asks it. */
    const graphql = async (instance: StartedServer, query: string): Promise<Response> => await browserFetch(`${base(instance)}/graphql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query }) });
    // The wiki is open before the press, as a reader's browser has it: the graph answers, with nothing of the fill yet.
    expect((await browserFetch(`${base(api[0]!)}/api/status`)).status).toBe(200);
    expect((await graphql(api[0]!, '{ allCodeFile(first: 100) { totalCount } }')).status).toBe(200);
    const absent = await graphql(api[0]!, `{ entity(id: "${ABSENT_UID}") { id } }`);
    expect(absent.status).toBe(200);
    expect(await absent.json()).toEqual({ data: { entity: null } });
    // The press goes to the first api instance; the fill is claimed by one of the two fill processes.
    const press = await browserFetch(`${base(api[0]!)}/api/fill-runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(press.status).toBe(202);
    const started = Date.now();
    // The other instance answers "idle" until the fill process has written the run: the press answers before the run
    // exists, so every answer but a settled one keeps the poll going.
    let state = 'idle';
    let lastStatus: unknown;
    while (state !== 'done' && state !== 'failed' && Date.now() - started < 600_000) {
      await new Promise((rest) => setTimeout(rest, 250));
      // The second api instance answers the status: the fill's state is the store's, not the pressing process's.
      const status = await (await browserFetch(`${base(api[1]!)}/api/status`)).json() as { fill: { state: string } };
      lastStatus = status;
      state = status.fill.state;
    }
    expect(state, `the fill did not end within 10 minutes: ${JSON.stringify(lastStatus)}`).toBe('done');
    // Every unit of the run published exactly once: no job was lost to the second fill instance and none was taken twice.
    // The store's folder is named by the product's id under the knowledge root, as every other caller resolves it.
    const owner = await createTestDatabaseOwner({ store: storeDatabasePath(productStoreFolder(join(work, 'home', 'shop'), storeRoot)), btreeGist: true });
    try {
      const status = lastStatus as { fill: { run: { runId: string } } };
      const units = await readRunUnits(owner, status.fill.run.runId);
      expect(units.length).toBeGreaterThan(0);
      expect(units.filter(unit => unit.state !== 'published').map(unit => `${unit.unitId}: ${unit.state}`)).toEqual([]);
      const publications = await owner.transaction('snapshot', async tx => {
        const records = await readRecordsIn(tx, 'vertex', 'system.unit', ['unit_name', 'generation'],
          (await tx.query<{ id: number }>("SELECT n.id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='system.unit'")).rows.map(row => row.id));
        const links = await edgeRowsIn(tx, 'system.operation-unit', 'to', records.map(row => row.id));
        const operations = await readRecordsIn(tx, 'vertex', 'system.operation', ['key'], links.map(link => link.from));
        const completed = new Set(operations.filter(operation => operation.values.key === 'complete').map(operation => operation.id));
        return records.map(unit => ({ unitId: String(unit.values.unit_name), generation: Number(unit.values.generation),
          count: links.filter(link => link.to === unit.id && completed.has(link.from)).length }));
      });
      expect(publications.filter(row => row.count !== 1).map(row => `${row.unitId}/${row.generation}: ${row.count}`)).toEqual([]);
      expect(publications.map(row => `${row.unitId}/${row.generation}`).sort()).toEqual(units.map(unit => `${unit.unitId}/${unit.generation}`).sort());
    } finally {
      await owner.close();
    }
    // Both api instances answer the pages the fill published, and they answer the same thing: the pages themselves are
    // identical byte for byte, and the status answers the same kinds and repository (the moment each process learned of
    // the run is its own, so the fill's own timestamps are not compared).
    // The fixture keeps the kinds its repository producers fill: files, folders and commits.
    for (const query of ['{ allCodeFile(first: 100) { totalCount } }', '{ allCodeDirectory(first: 100) { totalCount } }', '{ allCodeCommit(first: 100) { totalCount } }']) {
      const first = await graphql(api[0]!, query);
      const second = await graphql(api[1]!, query);
      expect(first.status, query).toBe(200);
      expect(second.status, query).toBe(200);
      expect(await first.text(), query).toBe(await second.text());
    }
    const statuses = await Promise.all(api.map(async (instance) => await (await browserFetch(`${base(instance)}/api/status`)).json() as { fill: { state: string }; kinds: unknown; repositories: unknown }));
    for (const status of statuses) expect(status.fill.state).toBe('done');
    expect(statuses[1]!.kinds).toEqual(statuses[0]!.kinds);
    expect(statuses[1]!.repositories).toEqual(statuses[0]!.repositories);
  }, 900_000);
});
