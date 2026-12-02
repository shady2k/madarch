import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { publishAgentJournal, type AgentJournalEntry } from '../src/graph/agent-journal.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { assertionValueTableName } from '../src/graph/contract.js';
import { pinContext } from '../src/graph/context.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { initializeOperationScope } from '../src/graph/operation-host.js';
import { newUid } from '../src/graph/uid.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { parseKinds, type KindsManifest } from '../src/product/manifest/kinds.js';
import { createTestDatabaseOwner, prepareTestStore } from './test-database.js';

const manifestText = `language: en
kinds:
  demo.page:
    source: graph
    key: [name]
    fields:
      - {name: name, type: text, producers: [agent]}
      - {name: description, type: text, producers: [agent], nullable: true}
  demo.file:
    source: graph
    key: [path]
    fields:
      - {name: path, type: text, producers: [agent]}
      - {name: blob, type: text, producers: [agent]}
  question:
    extends: system:question
    source: graph
    fields:
      - {name: question, type: text, producers: [agent], nullable: true}
      - {name: answer, type: text, producers: [person], nullable: true}
      - {name: resolved_at, type: timestamp, producers: [person], nullable: true}
edges:
  - name: question-about
    from: [question]
    to: [demo.page]
    cardinality: {from: {min: 0, max: 1}, to: {min: 0, max: null}}
    labels: {en: {out: asks about, in: questions}, ru: {out: касается, in: вопросы}}
  - name: demo.references
    from: [demo.page]
    to: [demo.page]
    cardinality: {from: {min: 0, max: null}, to: {min: 0, max: null}}
    labels: {en: {out: references, in: referenced by}, ru: {out: ссылается, in: упоминается}}
`;
const page = (name: string) => ({ kind: 'demo.page', key: { name } });
const file = (path: string) => ({ kind: 'demo.file', key: { path } });
const source = { producer: 'fixture.journal', producerVersion: '1' };
const answerer = { producer: 'fixture.answerer', producerVersion: '1' };

let folder: string;
let manifest: KindsManifest;
let contract: ReturnType<typeof graphContractOf>;
let owner: DatabaseOwner;
let firstPage: string, secondPage: string, questionOnly: string;
let visibleFact: string, removedFact: string, removedFile: string;
let openQuestion: string, answeredQuestion: string;

beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'madarch-journal-projection-'));
  const read = parseKinds(manifestText, join(folder, 'madarch/catalog.yaml'), folder);
  expect(read.findings).toEqual([]);
  const files = read.kinds.get('demo.file')!;
  manifest = { ...read, kinds: new Map(read.kinds), semanticBindings: new Map([['question', {
    kind: 'question', line: 1, fields: { questionText: 'question', answerText: 'answer', resolvedAt: 'resolved_at' },
  }]]) };
  (manifest.kinds as Map<string, typeof files>).set('demo.file', { ...files, fileText: { repository: 'repository', path: 'path', blob: 'blob' } });
  contract = withManifestContract(graphContractOf(manifest));
  owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });

  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [
        ...['first', 'second', 'question-only'].map(name => ({ ...page(name), ...source, values: {} })),
        ...['public.ts', 'removed-marker.ts'].map(path => ({ ...file(path), ...source, values: { blob: 'blob' } })),
      ], removals: [],
    });
  });
  const identities = await owner.run(tx => tx.query<{ name: string; uid: string; id: string }>(`
    SELECT coalesce(n.key->>'name',n.key->>'path') AS name, n.uid::text, n.id::text
    FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name IN ('demo.page','demo.file')`));
  const ids = new Map(identities.rows.map(row => [row.name, row]));
  firstPage = ids.get('first')!.uid;
  secondPage = ids.get('second')!.uid;
  questionOnly = ids.get('question-only')!.uid;
  removedFile = ids.get('removed-marker.ts')!.uid;
  [visibleFact, removedFact] = await owner.run(async tx => (await loadAssertions(tx, 'vertex', 'demo.file', ['blob'],
    ['public.ts', 'removed-marker.ts'].map(name => Number(ids.get(name)!.id))))
    .sort((a, b) => a.recordedSequence < b.recordedSequence ? -1 : 1).map(row => row.id)) as [string, string];

  openQuestion = newUid();
  answeredQuestion = newUid();
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    const questions = [{ kind: 'question', key: {}, uid: openQuestion }, { kind: 'question', key: {}, uid: answeredQuestion }];
    await publishGraphDrafts(tx, contract, {
      vertices: questions.map((ref, index) => ({ ...ref, ...source, values: { question: index === 0 ? 'Can you check this?' : 'Which value is correct?' } })),
      edges: [
        { kind: 'question-about', from: questions[0]!, to: page('question-only'), ...source },
        { kind: 'question-about', from: questions[1]!, to: page('first'), ...source },
      ], removals: [],
    });
    await startupBinding(tx, contract, answerer.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...questions[1]!, ...answerer, values: { answer: 'Use the second value.', resolved_at: '2026-01-01T00:00:00Z' } }], removals: [],
    });
  });
}, 60_000);

afterEach(async () => {
  await owner?.close();
  if (folder !== undefined) rmSync(folder, { recursive: true, force: true });
});

async function record(runName: string, subject: string, value: string | null, entries: readonly AgentJournalEntry[] = [], dropped = 0, language: string | null = 'en') {
  const runUid = newUid(), unitUid = newUid();
  await owner.transaction('write', async tx => {
    const { binding } = await startupBinding(tx, contract, source.producer);
    await initializeOperationScope(tx, contract, binding, runUid, unitUid);
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, contract, {
      vertices: value === null ? [] : [{ ...page(subject), ...source, values: { description: value }, ...(language === null ? {} : { lang: language }) }],
      removals: value === null ? [{ ...page(subject), producer: source.producer, selectedFields: ['description'] }] : [],
    });
    await publishAgentJournal(tx, contract, binding, {
      attempt: { job: newUid(), jobAttempt: 1, unitGeneration: 0 },
      scope: { runName, unitName: 'write-page', unitUid, dropped },
      operationUid: binding.operationUid,
      entries,
    });
  });
}

const selection = `query Journal($id: ID!, $run: String, $context: Int) {
  pageJournal(id: $id, run: $run, context: $context) {
    runs selectedRun
    attempts { unit number dropped entries { position kind label tool path } changes { field language operation before after } }
    questions { id text answer: response resolvedAt answerAuthor { label } }
  }
}`;

async function journal(id: string, variables: Record<string, unknown> = {}) {
  let queries = 0;
  const reader: DatabaseOwner = {
    ...owner,
    transaction: (kind, work) => owner.transaction(kind, tx => {
      expect(kind).toBe('snapshot');
      return work({ ...tx, query: (sql, params) => { queries += 1; return tx.query(sql, params); } });
    }),
  };
  const reply = await executeGraphql(reader, { manifest, folder }, { query: selection, variables: { id, ...variables } });
  expect(reply.body.errors).toBeUndefined();
  const data = reply.body.data as { pageJournal: {
    runs: string[]; selectedRun: string | null;
    attempts: { dropped: number; entries: { path: string | null }[]; changes: Record<string, unknown>[] }[];
    questions: Record<string, unknown>[];
  } };
  return { page: data.pageJournal, queries };
}

test('a new graph and an upgraded store both expose an empty journal and independent questions', async () => {
  const fresh = await journal(secondPage);
  expect(fresh.page).toEqual({ runs: [], selectedRun: null, attempts: [], questions: [] });
  const old = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  try {
    await old.transaction('write', async tx => {
      await startupBinding(tx, contract, source.producer);
      await publishGraphDrafts(tx, contract, { vertices: [{ ...page('legacy'), ...source, values: { description: 'Legacy fact' } }], removals: [] });
      await tx.query(`DROP TABLE "${assertionValueTableName('system.agent-journal-attempt', 'vertex', 'dropped')}"`);
      await tx.query("DELETE FROM madarch_meta.schema_stamp WHERE name='one-graph'");
    });
    await prepareTestStore(old, { contract });
    const graph = await executeGraphql(old, { manifest, folder }, { query: '{ allDemoPage { edges { node { id } } } }' });
    expect(graph.body.errors).toBeUndefined();
    const uid = (graph.body.data as { allDemoPage: { edges: { node: { id: string } }[] } }).allDemoPage.edges[0]!.node.id;
    const upgraded = await executeGraphql(old, { manifest, folder }, { query: selection, variables: { id: uid } });
    expect(upgraded.body).toMatchObject({ data: { pageJournal: { runs: [], attempts: [], questions: [] } } });
    expect(upgraded.body.errors).toBeUndefined();
  } finally {
    await old.close();
  }

  const read = (await journal(questionOnly)).page;
  expect(read.attempts).toEqual([]);
  expect(read.questions).toEqual([{ id: openQuestion, text: 'Can you check this?', answer: null, resolvedAt: null, answerAuthor: null }]);
});

test('page facts select runs, first provenance beats confirmation, and normalized entries and Q&A use fixed batches', async () => {
  await record('run-old', 'first', 'old value', [{ kind: 'tool-call', tool: 'read_file', state: 'completed', assertionUid: visibleFact }]);
  await journal(firstPage); // Warm the executor's template cache before comparing SQL statement counts.
  const small = await journal(firstPage);
  expect(small.page.attempts[0]?.entries).toMatchObject([{ path: 'public.ts' }]);
  const pinnedContext = Number(await owner.transaction('write', tx => pinContext(tx, '1', 'journal-fixture')));

  await record('run-other', 'second', 'other page');
  await record('run-confirmation', 'first', 'old value');
  expect((await journal(firstPage)).page.runs).toEqual(['run-old']);
  expect((await journal(secondPage)).page.runs).toEqual(['run-other']);

  await record('run-translation', 'first', 'autre langue', [], 0, 'fr');
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, { vertices: [], removals: [{ ...file('removed-marker.ts'), producer: source.producer }] });
  });
  await record('run-latest', 'first', 'new value', [
    { kind: 'plan-step', label: 'Read graph', state: 'completed' },
    { kind: 'tool-call', tool: 'read_file', state: 'completed', assertionUid: visibleFact },
    ...Array.from({ length: 298 }, (): AgentJournalEntry => ({ kind: 'tool-call', tool: 'read_file', state: 'completed', assertionUid: removedFact })),
  ], 12);
  const large = await journal(firstPage);
  expect(large.queries).toBe(small.queries);
  expect(large.page.runs).toEqual(['run-latest', 'run-translation', 'run-old']);
  expect(large.page.selectedRun).toBe('run-latest');
  expect(large.page.attempts[0]?.entries).toHaveLength(300);
  expect(large.page.attempts[0]?.entries[1]).toMatchObject({ path: 'public.ts' });
  expect(large.page.attempts[0]?.entries[2]).toMatchObject({ path: null });
  expect(large.page.attempts[0]?.dropped).toBe(12);
  expect(JSON.stringify(large.page)).not.toContain('removed-marker.ts');
  expect(JSON.stringify(large.page)).not.toContain(removedFile);
  expect(large.page.attempts[0]?.changes).toMatchObject([
    { field: 'description', language: 'en', operation: 'ASSERT', before: 'old value', after: 'new value' },
  ]);
  expect(large.page.questions).toMatchObject([{ id: answeredQuestion, answer: 'Use the second value.', answerAuthor: { label: 'fixture.answerer' } }]);
  expect((await journal(firstPage, { context: pinnedContext })).page.selectedRun).toBe('run-old');
  expect((await journal(firstPage, { run: '' })).page).toMatchObject({ selectedRun: '', attempts: [], questions: large.page.questions });
  expect((await journal(firstPage, { run: null })).page).toMatchObject({ selectedRun: null, attempts: [] });
  expect((await journal(firstPage, { run: 'run-old' })).page).toMatchObject({ selectedRun: 'run-old', attempts: [{ entries: [{ path: 'public.ts' }] }] });

  await record('run-before-retract', 'first', 'value to retract', [], 0, null);
  await record('run-retract', 'first', null);
  const withdrawn = (await journal(firstPage)).page;
  expect(withdrawn.selectedRun).toBe('run-retract');
  expect(withdrawn.attempts[0]?.changes).toContainEqual({ field: 'description', language: null, operation: 'RETRACT', before: 'value to retract', after: null });
});

test('a merged page reads the alias’s fact and compares it with a later fact on the survivor', async () => {
  await record('run-alias', 'second', 'value from alias');
  const merge = { kind: 'system.merge', uid: newUid(), key: {} };
  const members = [{ ...page('first'), uid: firstPage }, { ...page('second'), uid: secondPage }];
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, 'fixture.merge');
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...merge, values: { state: 'ACTIVE', reason: 'The fixture pages describe the same thing.' }, producer: 'fixture.merge', producerVersion: '1' }],
      edges: [
        ...members.map(to => ({ kind: 'system.merge-member', from: merge, to, discriminator: to.uid, producer: 'fixture.merge', producerVersion: '1' })),
        { kind: 'system.merge-survivor', from: merge, to: members[0]!, producer: 'fixture.merge', producerVersion: '1' },
      ], removals: [],
    });
  });
  expect((await journal(firstPage)).page.selectedRun).toBe('run-alias');
  expect((await journal(secondPage)).page.selectedRun).toBe('run-alias');
  await record('run-after-merge', 'first', 'value on survivor');
  expect((await journal(firstPage)).page.attempts[0]?.changes).toMatchObject([
    { field: 'description', language: 'en', before: 'value from alias', after: 'value on survivor' },
  ]);
});

test('a visible outgoing relation belongs to the source page’s journal', async () => {
  const runUid = newUid(), unitUid = newUid();
  await owner.transaction('write', async tx => {
    const { binding } = await startupBinding(tx, contract, source.producer);
    await initializeOperationScope(tx, contract, binding, runUid, unitUid);
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, contract, { vertices: [], removals: [],
      edges: [{ kind: 'demo.references', from: page('first'), to: page('second'), ...source }] });
    await publishAgentJournal(tx, contract, binding, {
      attempt: { job: newUid(), jobAttempt: 1, unitGeneration: 0 },
      scope: { runName: 'run-relations', unitName: 'relate-pages', unitUid },
      operationUid: binding.operationUid, entries: [],
    });
  });
  const first = await executeGraphql(owner, { manifest, folder }, {
    query: 'query Journal($id: ID!) { pageJournal(id: $id) { selectedRun attempts { changes { relation field after } } } }',
    variables: { id: firstPage },
  });
  expect(first.body.errors).toBeUndefined();
  expect(first.body.data).toMatchObject({ pageJournal: { selectedRun: 'run-relations',
    attempts: [{ changes: [{ relation: 'demo.references', field: '$exists', after: 'true' }] }] } });
  expect((await journal(secondPage)).page.selectedRun).toBeNull();
});
