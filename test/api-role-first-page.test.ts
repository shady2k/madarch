import { browserFetch } from './browser-session.js';
import { publishValidatedManifests, readPublishedManifest, validateProductManifests } from '../src/graph/manifest-publication.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
/**
 * The api role's first page on a filled-size store (review of d3e9e50c): a filled product whose newest run's
 * trace holds 150 000 spans. The status answer must not parse the whole trace for every poll; the first answer
 * is bounded, and the later answers are the cached reading.
 */
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDraft } from '../src/product/draft.js';
import { knowledgeRootOf, productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { createDatabaseOwner } from '../src/adapters/database-owner.js';
import { advanceRun, createRun } from '../src/graph/fill-state.js';
import { KnowledgeProduct } from '../src/knowledge/product.js';
import { TraceSpanReader } from '../src/obs/trace-report.js';
import { writeFillEnd } from '../src/graph/fill-orchestration.js';
import type { StartedServer } from '../src/server/http.js';
import { prepareTestProduct, startPreparedServer as startServer } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY, withRepositoryPluginsOnly } from './knowledge-fixture.js';

const env = gitEnv(SAMPLE_IDENTITY);
let root = '';
let product = '';
let server: StartedServer | undefined;
let releasePreparation: (() => Promise<void>) | undefined;
/** The bytes the server's trace reads took, counted at the reader every trace read goes through. */
let traceBytes = 0;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-api-role-'));
  const home = join(root, 'products');
  const app = join(root, 'app');
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'index.html'), '<!doctype html><title>wiki</title>\n');
  const draft = createDraft({ home, name: 'api-role', gitEnv: env });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  product = draft.folder;
  withRepositoryPluginsOnly(product);
  // The case reads the status page of a store an api role serves after a fill: the store holds the published manifest
  // and the store's own record of a finished run, and the case reads no filled fact. Publishing the fixture manifest
  // through the store preparation and manifest publication the other api tests use keeps every assertion of the case,
  // where a full fill spent 18.6-19.5 s on a runner for facts nothing here reads.
  releasePreparation = await prepareTestProduct(product, home);
  const store = productStoreFolder(product, knowledgeRootOf(home));
  mkdirSync(join(store, 'traces'), { recursive: true });
  const start = 1_700_000_000_000_000_000;
  const lines: string[] = [];
  for (let at = 0; at < 150_000; at += 1) {
    lines.push(JSON.stringify({
      traceId: 'trace', spanId: `span-${String(at)}`, name: at % 10 === 0 ? 'db.SELECT' : 'fill.unit',
      startTimeUnixNano: start + at * 1_000, endTimeUnixNano: start + at * 1_000 + 900,
      attributes: [{ key: 'madarch.step', value: { stringValue: 'repository-tree' } }],
    }));
  }
  const runId = 'fill-20261109T000000000Z';
  const owner = await createDatabaseOwner({ store: storeDatabasePath(store), connectOnly: true });
  try {
    const validated = validateProductManifests(product);
    if (!validated.ok || validated.value === undefined) throw new Error('fixture manifest validation failed');
    await publishValidatedManifests(owner, validated.value);
    const manifest = await owner.run(tx => readPublishedManifest(tx));
    if (manifest === undefined) throw new Error('prepared fixture manifest missing');
    const database = { transaction: owner.transaction.bind(owner), graphContract: withAssertionContract(withManifestContract(graphContractOf(manifest))) };
    // A filled product is what the page reports as filled: one finished run stands before the run the case asserts,
    // which stays the newest and in state `created` exactly as the page showed it before this setup changed.
    const finished = 'fixture-fill-finished';
    await createRun(database, { runId: finished, product: 'api-role', at: Date.now() - 60_000 });
    await advanceRun(database, { runId: finished, event: { type: 'plan', at: Date.now() - 59_000, configuration: 'fixture' } });
    await advanceRun(database, { runId: finished, event: { type: 'start', at: Date.now() - 58_000, stages: 1 } });
    await advanceRun(database, { runId: finished, event: { type: 'complete', at: Date.now() - 57_000, evidence: { runnable: 0, inFlight: 0, waiting: 0, coverageMet: true } } });
    await writeFillEnd(database, { runId: finished, state: 'succeeded' });
    await createRun(database, { runId, product: 'api-role', at: Date.now() + 1_000 });
  }
  finally { await owner.close(); }
  writeFileSync(join(store, 'traces', `${runId}.jsonl`), `${lines.join('\n')}\n`);
  // Every byte a trace read takes is counted at the one place a trace is read: what this file answers is the bytes the
  // status poll read of it, never the milliseconds the poll took (ALX-2211).
  const held = KnowledgeProduct as unknown as { traceReader: TraceSpanReader };
  traceBytes = 0;
  held.traceReader = new TraceSpanReader((fd, buffer, offset, length, position) => {
    const read = readSync(fd, buffer, offset, length, position);
    traceBytes += read;
    return read;
  });
  server = await startServer({ productFolder: product, knowledgeRoot: knowledgeRootOf(home), appFolder: app, port: 0, log: () => undefined, errorLog: () => undefined });
}, 120_000);

afterAll(async () => {
  await server?.stop();
  await releasePreparation?.();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

test('a graph page can read while a fill is recorded without loading its operational snapshot', async () => {
  const implementation = KnowledgeProduct.prototype as unknown as { productFillState(): Promise<unknown> };
  const fillState = spyOn(implementation, 'productFillState');
  try {
    const response = await browserFetch(`${server!.url}/graphql`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ operationName: 'Page', query: `query Source {
        source(repository: "unlinked", path: "README.md") { text }
      }
      query Page { header: home { id kind label } }` }),
    });
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.errors).toBeUndefined();
    expect(body.data).toEqual({ header: { id: expect.any(String), kind: expect.any(String), label: expect.any(String) } });
    expect(fillState).not.toHaveBeenCalled();
  } finally {
    fillState.mockRestore();
  }
});

test('the first status answer on a 150 000-span store reads no byte of the trace', async () => {
  const at = Date.now();
  const answer = await browserFetch(`${server!.url}/api/status`, { headers: { accept: 'application/json' } });
  const elapsed = Date.now() - at;
  expect(answer.status).toBe(200);
  const body = await answer.json();
  expect(body.manifest).toBe('ok');
  expect(body.fill.run.runId).toBe('fill-20261109T000000000Z');
  expect(body.fill.run.state).toBe('created');
  // The poll states the run, and the trace is the run page's own answer: this poll read not one byte of the 150 000
  // spans (ALX-2211), where it used to parse 6.7 kB of them per request.
  expect(body.fill.run.spans).toBe(0);
  expect(body.fill.run.steps).toEqual([]);
  // A fill now writes about 300 spans; 150 000 is a store left by a fill before the trace was bounded. The
  // quadratic reading this guards against took 303 s here; measured after the fix: 1.0 s on the worker VM,
  // 2.1 s on the CI runner (run 42722618397), so 5 s keeps the guard without timing the runner. The bounds are the
  // requirement's own (docs/changes/madarch-64o5.32/capabilities/fill-orchestrator.md:339: "first answer arrives
  // within 5 seconds and the unchanged second answer within 50 milliseconds"), on the GitHub ubuntu-24.04, 4 vCPU
  // runner; MADARCH_SKIP_PERF drops them where that shape is not the machine under test.
  if (process.env['MADARCH_SKIP_PERF'] === undefined) expect(elapsed).toBeLessThan(5_000);
  expect(traceBytes, 'the status poll read bytes of the run\'s trace').toBe(0);
  const secondAt = Date.now();
  const second = await browserFetch(`${server!.url}/api/status`, { headers: { accept: 'application/json' } });
  const secondElapsed = Date.now() - secondAt;
  expect(second.status).toBe(200);
  if (process.env['MADARCH_SKIP_PERF'] === undefined) expect(secondElapsed).toBeLessThan(50);
  expect(traceBytes, 'the second status poll read bytes of the run\'s trace').toBe(0);
  // The run's own page is where the trace is read, and there it is the whole record of the run.
  const runAt = Date.now();
  const runAnswer = await browserFetch(`${server!.url}/api/fill-runs/fill-20261109T000000000Z`, { headers: { accept: 'application/json' } });
  const runElapsed = Date.now() - runAt;
  expect(runAnswer.status).toBe(200);
  const run = (await runAnswer.json()) as { run: { summary: { spans: number; steps: { step: string }[] } } };
  expect(run.run.summary.spans).toBe(150_000);
  expect(run.run.summary.steps.map((step) => step.step)).toEqual(['repository-tree']);
  expect(traceBytes).toBeGreaterThan(0);
  // The run page parses the whole record, and it is read once per page, not per poll.
  if (process.env['MADARCH_SKIP_PERF'] === undefined) expect(runElapsed).toBeLessThan(5_000);
}, 30_000);
