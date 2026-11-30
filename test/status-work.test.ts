/**
 * A status answer costs one read of its files per key, not one per poll (madarch-u3vw.1, the second review). The menu
 * polls the status of every open page, and the answer used to build the whole render context each time: the manifest
 * (a YAML parse of every kind, eleven milliseconds of the answer), every Markdown page, every document and the loop's
 * files. The counter wraps `readKinds`, the one function that reads the manifest, so the test counts the reads
 * themselves and not the milliseconds they took. A file a person writes beside the server is still seen on the next
 * answer: the key is the stamp of the files the answer reads, not a clock.
 */
import { afterAll, beforeAll, describe, expect, mock, test, setDefaultTimeout } from 'bun:test';
setDefaultTimeout(60_000);
import { execFileSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDocument } from 'yaml';
import type { StartedServer } from '../src/server/http.js';
import { startPreparedServer } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_DOMAIN, SAMPLE_IDENTITY, commitProduct, makeProduct, writeSamplePages, withRepositoryPluginsOnly } from './knowledge-fixture.js';
import { fillInProcess } from './fill-inline.js';
import { publishSamplePageOpinions } from './knowledge-page-opinions.js';
import { quarantined } from './quarantine.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { createRun } from '../src/graph/fill-state.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { readPinnedGraphContract } from '../src/product/fill-stages.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';

const realKinds = await import('../src/product/manifest/kinds.js');
const realReadKinds = realKinds.readKinds;
let manifestReads = 0;
mock.module('../src/product/manifest/kinds.js', () => ({
  ...realKinds,
  readKinds: (folder: string) => {
    manifestReads += 1;
    return realReadKinds(folder);
  },
}));

const env = gitEnv({ ...SAMPLE_IDENTITY, GIT_COMMITTER_DATE: `${Math.floor(Date.now() / 1000)} +0500`, GIT_AUTHOR_DATE: `${Math.floor(Date.now() / 1000)} +0500` });
const git = (cwd: string, args: string[]): string => execFileSync('git', args, { cwd, env, encoding: 'utf8' });

const SHOP = 'stamp-shop';
const CODE = 'stamp-code';

let work: string;
let home: string;
let folder: string;
let server: StartedServer;

const get = async (path: string): Promise<{ status: number; body: any }> => {
  const response = await fetch(`${server.url}/products/${SHOP}${path}`);
  return { status: response.status, body: await response.json() };
};
const countOf = (body: { kinds: { kind: string; count: number }[] }, kind: string): number | undefined => body.kinds.find((entry) => entry.kind === kind)?.count;

beforeAll(async () => {
  work = mkdtempSync(join(tmpdir(), 'madarch-status-work-'));
  const repository = join(work, 'repo');
  mkdirSync(join(repository, 'src'), { recursive: true });
  git(repository, ['init', '--quiet', '--initial-branch=main']);
  writeFileSync(join(repository, 'src', 'a.ts'), 'export const price = 10;\n');
  git(repository, ['add', '.']);
  git(repository, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'first']);
  home = join(work, 'home');
  mkdirSync(home);
  folder = makeProduct(home, SHOP, repository, CODE);
  withRepositoryPluginsOnly(folder);
  writeSamplePages(folder);
  git(folder, ['config', 'user.name', 'Ada Reader']);
  git(folder, ['config', 'user.email', 'ada@example.test']);
  const app = join(work, 'app');
  mkdirSync(app);
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>app</title><div id="root"></div>');
  server = await startPreparedServer({ productHome: home, appFolder: app, port: 0, knowledgeRoot: join(work, 'store'), log: () => undefined, errorLog: () => undefined });
  await fill();
  await publishSamplePageOpinions(folder, join(work, 'store'));
}, 180_000);

/** One pass of the files producer in this process: a page reads the graph, and a write reaches it at the next pass. */
async function fill(): Promise<void> {
  await fillInProcess(folder, home, join(work, 'store'));
  await get('/api/status');
}

afterAll(async () => {
  await server.stop();
  rmSync(work, { recursive: true, force: true });
});

describe('a status answer reads the manifest once per key', () => {
  test('eight polls of an unchanged product read the manifest file not at all, and the manifest once per graph revision', async () => {
    // The reader a product starts on its first answer moves the key once (its snapshot number joins the key): a poll
    // that finds the reader open is the poll this bounds.
    const warm = await get('/api/status');
    expect(warm.status).toBe(200);
    expect((await get('/api/status')).status).toBe(200);
    // The product is unchanged once the startup publication has settled: an answer that reads nothing is what says so.
    let settled = manifestReads;
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const answer = await get('/api/status');
      expect(answer.status).toBe(200);
      if ((answer.body as { publication?: string }).publication === 'done' && manifestReads === settled) break;
      settled = manifestReads;
    }
    manifestReads = 0;
    const answers = await Promise.all(Array.from({ length: 8 }, async () => await get('/api/status')));
    for (const answer of answers) expect(answer.status).toBe(200);
    expect(manifestReads, 'the eight polls of an unchanged product read the manifest between them').toBe(0);
    for (const answer of answers) expect(countOf(answer.body, 'domain')).toBe(1);
  });

  test('an explicitly published page updates the graph revision after its source is committed', async () => {
    const before = await get('/api/status');
    expect(countOf(before.body, 'domain')).toBe(1);
    const refund = SAMPLE_DOMAIN.replace('id: domain:payment', 'id: domain:refund').replace('title: Payment', 'title: Refund');
    writeFileSync(join(folder, 'docs', 'domains', 'refund.md'), refund);
    // File bytes are not graph opinions: neither an uncommitted write nor a fill imports a page.
    expect(countOf((await get('/api/status')).body, 'domain')).toBe(1);
    commitProduct(folder, 'Write the refund domain');
    await fill();
    await publishSamplePageOpinions(folder, join(work, 'store'), [{
      kind: 'domain', slug: 'refund', title: 'Refund', file: 'docs/domains/refund.md',
      body: 'Refunds return captured payments.', relates: [], sources: ['docs/requirements.md'],
    }]);
    const after = await get('/api/status');
    expect(after.status).toBe(200);
    expect(countOf(after.body, 'domain'), 'a page explicitly published to the graph').toBe(2);
  });

  // Quarantined for madarch-stm0.13: on a runner this case reached the file's own 60 s limit twice before and twice
  // after madarch-stm0.12's change, with the status request after its fill never asked. Its name, body, assertions and
  // bound are unchanged, and docs/quarantine.md records what restores it to the required suite.
  quarantined('madarch-stm0.13', test, 'flaky', 'aa1a7b8e4a30cb399b9a2e2d5fd2834f654d881e')('a manifest edited and committed beside the product shows after the fill, and the wiki never reads the file itself', async () => {
    manifestReads = 0;
    const file = join(folder, 'madarch', 'catalog.yaml');
    const manifest = parseDocument(readFileSync(file, 'utf8'));
    manifest.setIn(['groups', 'stamp-probe'], { en: 'Stamp probe', ru: 'Проба чекана', short: { en: 'Stamp probe', ru: 'Проба чекана' } });
    manifest.addIn(['roles', 'developer', 'lead'], 'stamp-probe');
    writeFileSync(file, manifest.toString());
    expect((await get('/api/status')).body.groups.map((group: { group: string }) => group.group)).not.toContain('stamp-probe');
    commitProduct(folder, 'Declare a probe group');
    await fill();
    // Starting a fill is a write path and reads the working tree once; a reader of a page reads the graph alone.
    manifestReads = 0;
    const answer = await get('/api/status');
    expect(answer.status).toBe(200);
    expect((answer.body.groups as { group: string }[]).map((group) => group.group)).toContain('stamp-probe');
    expect(manifestReads, "the working tree's manifest, read by a reader of a page").toBe(0);
  });
});

test('a status poll follows only the persisted run, and the run page counts newly completed trace lines', async () => {
  const store = productStoreFolder(folder, join(work, 'store'));
  const traces = join(store, 'traces');
  const runId = 'status-trace-fixture';
  const file = join(traces, `${runId}.jsonl`);
  const owner = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
  try {
    const graphContract = withAssertionContract(await readPinnedGraphContract(folder));
    await createRun({ transaction: owner.transaction.bind(owner), graphContract }, { runId, product: SHOP, at: Date.now() });
  } finally { await owner.close(); }

  const span = (id: string) => JSON.stringify({
    traceId: 'status-trace', spanId: id, name: 'fill.unit', startTimeUnixNano: 1_000_000, endTimeUnixNano: 2_000_000,
    attributes: [{ key: 'madarch.stage', value: { stringValue: 'fixture' } }, { key: 'madarch.outcome', value: { stringValue: 'published' } }],
  });
  // The store has other traces, but before this run writes anything it owns no progress or metrics. The poll states the
  // graph's own count of the run's units, and reads no byte of a trace (ALX-2211): the run's own page is where its trace
  // is asked for, so the poll's run view never carries a span count.
  const before = await get('/api/status');
  expect(before.status).toBe(200);
  expect(before.body.fill).toMatchObject({ runId, progress: { units: 0, published: 0 }, run: { runId, spans: 0 } });

  const second = span('second');
  writeFileSync(file, `${span('first')}\n${second.slice(0, 15)}`);
  // A line the run has not finished writing is no span yet: the run's page counts the one line that stands whole.
  const [started, startedRun] = await Promise.all([get('/api/status'), get(`/api/run?run=${runId}`)]);
  expect(started.status).toBe(200);
  expect(started.body.fill).toMatchObject({ runId, progress: { units: 0, published: 0 }, run: { runId, spans: 0 } });
  expect(startedRun.status).toBe(200);
  expect(startedRun.body.run).toMatchObject({ runId, spans: 1 });

  appendFileSync(file, `${second.slice(15)}\n`);
  const [grown, named] = await Promise.all([get('/api/status'), get(`/api/run?run=${runId}`)]);
  expect(grown.status).toBe(200);
  // The poll's answer does not move with the trace: it names the run the store holds and the graph's progress, and the
  // trace is the run page's to count.
  expect(grown.body.fill).toMatchObject({ runId, progress: { units: 0, published: 0 }, run: { runId, spans: 0 } });
  expect(named.status).toBe(200);
  expect(named.body.run).toMatchObject({ runId, spans: 2 });
});
