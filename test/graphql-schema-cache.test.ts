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
import { readKindAssertions } from '../src/graph/records.js';
import { writeAssertions } from '../src/graph/write.js';
import { publishValidatedManifests, readPublishedManifestWithRevision, startupBinding, validateProductManifests } from '../src/graph/manifest-publication.js';
import { createRun } from '../src/graph/fill-state.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { closeTrace, openTrace, runInTrace } from '../src/obs/trace.js';
import { prepareTestProduct } from './prepared-server.js';
import { gitEnv } from './git-env.js';
import { SAMPLE_IDENTITY } from './knowledge-fixture.js';
import { productPageTemplate } from '../src/knowledge/page-template-kind.js';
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

/**
 * One page's read, with the spans it made: the derivations of the published model and the reads of its templates are what
 * this file counts.
 */
async function read(label: string): Promise<{ data: unknown; derives: number; templates: number; catalogue: number; home: number }> {
  traceIndex += 1;
  const trace = openTrace({ store: join(root, 'traces'), runId: `${label}-${String(traceIndex)}`, console: false });
  try {
    const answer = await runInTrace(trace, () => executeGraphql(owner, { folder }, { query: '{ bootstrap { structureRevision home { id } templates { name body } } navigation { kinds { kind count } } }' }));
    if (answer.status !== 200) throw new Error(`HTTP ${String(answer.status)}: ${JSON.stringify(answer.body)}`);
    closeTrace(trace);
    const spans = readFileSync(trace.file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as { name: string });
    return {
      data: (answer.body as { data?: unknown }).data,
      derives: spans.filter((span) => span.name === 'graphql.schema.derive').length,
      templates: spans.filter((span) => span.name === 'graph.templates.read').length,
      catalogue: spans.filter((span) => span.name === 'graph.catalogue.read').length,
      home: spans.filter((span) => span.name === 'graph.home.read').length,
    };
  } finally {
    closeTrace(trace);
  }
}

test('a second operation at the same catalogue revision derives no model, and the answers are the same', async () => {
  const first = await read('first');
  expect(first.derives).toBe(1);
  expect(first.catalogue).toBe(0);
  expect(first.home).toBe(1);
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
  // The cache this case reads is warmed by its own first read: a run of this test alone must not depend on the case before it.
  await read('warm-up');
  const before = await read('before-run');
  expect(before.derives).toBe(0);
  expect(before.templates).toBe(0);
  const manifest = await owner.transaction('snapshot', async (tx) => await readPublishedManifestWithRevision(tx));
  if (manifest === undefined) throw new Error('the fixture store publishes no manifest');
  await createRun({ transaction: owner.transaction.bind(owner), graphContract: withAssertionContract(withManifestContract(graphContractOf(manifest.manifest as KindsManifest))) }, { runId: 'cache-run', product: 'cached', at: 100 });
  const after = await read('after-run');
  expect(after.derives).toBe(0);
}, 60_000);

test('a template edited in the graph is read again, though its publication fingerprint stands', async () => {
  const warm = await read('template-warm');
  expect(warm.templates).toBe(0);
  const published = await owner.transaction('snapshot', async (tx) => await readPublishedManifestWithRevision(tx));
  if (published === undefined) throw new Error('the fixture store publishes no manifest');
  const contract = withAssertionContract(withManifestContract(graphContractOf(published.manifest as KindsManifest)));
  const { name: kind, bodyField } = productPageTemplate(published.manifest as KindsManifest);
  await owner.transaction('write', async (tx) => {
    const installed = await startupBinding(tx, contract, 'fixture');
    const rows = await readKindAssertions(tx, 'vertex', kind, [bodyField], { contract: installed.contract });
    const entity = rows[0];
    if (entity === undefined) throw new Error('the fixture store holds no page template to edit');
    // A template's body is the graph's own fact: it is written as an assertion, and no publication runs.
    await writeAssertions(tx, installed.contract, [{ sort: 'vertex', kind, subjectId: String(entity.id), property: bodyField, operation: 'assert', value: `${String(entity.values[bodyField])}\n# edited in the graph` }]);
  });
  const edited = await read('template-edited');
  expect(edited.templates).toBe(1);
  expect(edited.data).not.toEqual(warm.data);
  // The publication fingerprint stands: what moved the answer is the template's own revision, not the catalogue's.
  const after = await owner.transaction('snapshot', async (tx) => await readPublishedManifestWithRevision(tx));
  expect(after?.revision).toBe(published.revision);
}, 60_000);
