/**
 * The published model is derived once per catalogue revision (ALX-2181): the second operation at the same publication
 * derives no SDL, a publication of the fill's own kinds derives none either, and the answers are the same ones. The
 * revision is the store's publication fingerprint, and the derive is a span, so a trace is what counts the derivations.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDatabaseOwner, type DatabaseOwner } from '../src/adapters/database-owner.js';
import { createDraft } from '../src/product/draft.js';
import { productStoreFolder, storeDatabasePath } from '../src/product/store.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { publishValidatedManifests, readPublishedManifestWithRevision, validateProductManifests } from '../src/graph/manifest-publication.js';
import { createRun } from '../src/graph/fill-state.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { prepareTestProduct } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import type { KindsManifest } from '../src/product/manifest/kinds.js';

let root = '';
let folder = '';
let owner: DatabaseOwner;
let release: () => Promise<void>;
let traceIndex = 0;

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'madarch-schema-cache-'));
  const home = join(root, 'products'), storeRoot = join(root, 'stores');
  const draft = createDraft({ home, name: 'cached', gitEnv: gitEnv(SAMPLE_IDENTITY) });
  if (draft.outcome !== 'created') throw new Error(JSON.stringify(draft));
  folder = draft.folder;
  release = await prepareTestProduct(folder, home, storeRoot);
  owner = await createDatabaseOwner({ store: storeDatabasePath(productStoreFolder(folder, storeRoot)), connectOnly: true });
  const validated = validateProductManifests(folder);
  if (!validated.ok || validated.value === undefined) throw new Error('fixture manifest validation failed');
  await publishValidatedManifests(owner, validated.value);
}, 120_000);

afterAll(async () => {
  await owner?.close();
  await release?.();
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

/** One page's read, with the spans it made: the derivations of the published model are what this file counts. */
async function read(label: string): Promise<{ data: unknown; derives: number }> {
  traceIndex += 1;
  const trace = openTrace({ store: join(root, 'traces'), runId: `${label}-${String(traceIndex)}`, console: false });
  try {
    const answer = await runInTrace(trace, () => executeGraphql(owner, { folder }, { query: '{ bootstrap { structureRevision home { id } } navigation { kinds { kind count } } }' }));
    if (answer.status !== 200) throw new Error(`HTTP ${String(answer.status)}: ${JSON.stringify(answer.body)}`);
    closeTrace(trace);
    const spans = readFileSync(trace.file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { name: string });
    return { data: (answer.body as { data?: unknown }).data, derives: spans.filter((span) => span.name === 'graphql.schema.derive').length };
  } finally {
    closeTrace(trace);
  }
}

test('a second operation at the same catalogue revision derives no model, and the answers are the same', async () => {
  const first = await read('first');
  expect(first.derives).toBe(1);
  const second = await read('second');
  expect(second.derives).toBe(0);
  expect(second.data).toEqual(first.data);
  // The revision the cache is keyed by is the store's own publication fingerprint, not a fact counter.
  const published = await owner.transaction('snapshot', async (tx) => await readPublishedManifestWithRevision(tx));
  if (published === undefined) throw new Error('the fixture store publishes no manifest');
  expect(published.fingerprint).toBe(true);
  expect(published.revision).not.toBe('');
}, 60_000);

test('a publication of the fill\u2019s own kinds derives no model, while its facts move', async () => {
  const before = await read('before-run');
  expect(before.derives).toBe(0);
  const manifest = await owner.transaction('snapshot', async (tx) => await readPublishedManifestWithRevision(tx));
  if (manifest === undefined) throw new Error('the fixture store publishes no manifest');
  await createRun({ transaction: owner.transaction.bind(owner), graphContract: withAssertionContract(withManifestContract(graphContractOf(manifest.manifest as KindsManifest))) }, { runId: 'cache-run', product: 'cached', at: 100 });
  const after = await read('after-run');
  expect(after.derives).toBe(0);
}, 60_000);
