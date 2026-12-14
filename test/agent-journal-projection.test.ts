import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT, publishAgentJournal, type AgentJournalEntry } from '../src/graph/agent-journal.js';
import { readGenerationsQuestions, readRunQuestions, readWaitingQuestions } from '../src/graph/questions.js';
import { readSubjectsByValueIn } from '../src/graph/fill-state.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { assertionValueTableName, type EdgeDraft } from '../src/graph/contract.js';
import { pinContext } from '../src/graph/context.js';
import { executeGraphql } from '../src/graph/graphql-execute.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { createOperationHost, initializeOperationScope } from '../src/graph/operation-host.js';
import { newUid } from '../src/graph/uid.js';
import { bindWriteCapability, publishGraphDrafts, writeAssertion } from '../src/graph/write.js';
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
  code.file:
    source: graph
    key: [path]
    fields:
      - {name: path, type: text, producers: [agent]}
      - {name: blob, type: text, producers: [agent]}
      - {name: removed_at, type: timestamp, producers: [agent], nullable: true}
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
    to: [demo.page, code.file]
    cardinality: {from: {min: 0, max: null}, to: {min: 0, max: null}}
    labels: {en: {out: references, in: referenced by}, ru: {out: ссылается, in: упоминается}}
    fields:
      - {name: note, type: text, producers: [agent], nullable: true}
`;
const page = (name: string) => ({ kind: 'demo.page', key: { name } });
const file = (path: string) => ({ kind: 'code.file', key: { path } });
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
  const files = read.kinds.get('code.file')!;
  manifest = { ...read, kinds: new Map(read.kinds), semanticBindings: new Map([['question', {
    kind: 'question', line: 1, fields: { questionText: 'question', answerText: 'answer', resolvedAt: 'resolved_at' },
  }]]) };
  (manifest.kinds as Map<string, typeof files>).set('code.file', { ...files, fileText: { repository: 'repository', path: 'path', blob: 'blob' } });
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
    FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name IN ('demo.page','code.file')`));
  const ids = new Map(identities.rows.map(row => [row.name, row]));
  firstPage = ids.get('first')!.uid;
  secondPage = ids.get('second')!.uid;
  questionOnly = ids.get('question-only')!.uid;
  removedFile = ids.get('removed-marker.ts')!.uid;
  [visibleFact, removedFact] = await owner.run(async tx => (await loadAssertions(tx, 'vertex', 'code.file', ['blob'],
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

async function record(runName: string, subject: string, value: string | null, entries: readonly AgentJournalEntry[] = [], dropped = 0, language: string | null = 'en',
  period?: { readonly context: number; readonly from: string; readonly to?: string }, unitName = 'write-page', generation = 0,
) {
  const runUid = newUid(), unitUid = newUid();
  const context = period?.context ?? 1;
  await owner.transaction('write', async tx => {
    const installed = await startupBinding(tx, contract, source.producer);
    const binding = { ...installed.binding, context };
    await initializeOperationScope(tx, contract, binding, runUid, unitUid, context);
    bindWriteCapability(tx, binding);
    if (period !== undefined) {
      // Publish the operation through the usual path before attaching a fact with its own validity interval.
      await publishGraphDrafts(tx, contract, {
        vertices: [{ kind: 'system.operation', uid: binding.operationUid, key: {}, ...source, values: {} }], removals: [],
      }, context);
      const { rows } = await tx.query<{ id: string }>(
        "SELECT n.id::text FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='demo.page' AND n.key->>'name'=$1", [subject]);
      await writeAssertion(tx, contract, { sort: 'vertex', kind: 'demo.page', subjectId: rows[0]!.id, property: 'description',
        operation: 'assert', value, language, validFrom: period.from, validTo: period.to }, context);
    } else await publishGraphDrafts(tx, contract, {
      vertices: value === null ? [] : [{ ...page(subject), ...source, values: { description: value }, ...(language === null ? {} : { lang: language }) }],
      removals: value === null ? [{ ...page(subject), producer: source.producer, selectedFields: ['description'] }] : [],
    });
    await publishAgentJournal(tx, contract, binding, {
      attempt: { job: newUid(), jobAttempt: 1, unitGeneration: generation },
      scope: { runName, unitName, unitUid, dropped },
      operationUid: binding.operationUid,
      entries,
    });
  });
}

const selection = `query Journal($id: ID!, $run: String, $context: Int, $validAt: DateTime) {
  pageJournal(id: $id, run: $run, context: $context, validAt: $validAt) {
    runs selectedRun
    attempts { unit number dropped entries { position kind label tool path } changes { field language operation before after } }
    questions { id text answer: response resolvedAt answerAuthor { label } askedByAgent }
  }
}`;

interface PlanNode {
  readonly Plans?: readonly PlanNode[];
  readonly 'Relation Name'?: string;
  readonly 'Index Cond'?: string;
  readonly 'Subplan Name'?: string;
  readonly 'Actual Loops'?: number;
}

function planNodes(plan: PlanNode): PlanNode[] {
  return [plan, ...(plan.Plans ?? []).flatMap(planNodes)];
}

async function journal(id: string, variables: Record<string, unknown> = {}, explainTarget?: readonly [string, number]) {
  let queries = 0;
  const plans: PlanNode[] = [];
  const reader: DatabaseOwner = {
    ...owner,
    transaction: (kind, work) => owner.transaction(kind, tx => {
      expect(kind).toBe('snapshot');
      return work({ ...tx, query: async (sql, params) => {
        queries += 1;
        if (explainTarget !== undefined && params?.some(param =>
          Array.isArray(param) && explainTarget.some(target => param.includes(target)))) {
          const result = await tx.query<{ 'QUERY PLAN': [{ Plan: PlanNode }] }>(`EXPLAIN (ANALYZE, FORMAT JSON) ${sql}`, params);
          plans.push(...planNodes(result.rows[0]!['QUERY PLAN'][0].Plan));
        }
        return tx.query(sql, params);
      } });
    }),
  };
  const reply = await executeGraphql(reader, { manifest, folder }, { query: selection, variables: { id, ...variables } });
  expect(reply.body.errors).toBeUndefined();
  const data = reply.body.data as { pageJournal: {
    runs: string[]; selectedRun: string | null;
    attempts: { dropped: number; entries: { path: string | null }[]; changes: Record<string, unknown>[] }[];
    questions: Record<string, unknown>[];
  } };
  return { page: data.pageJournal, queries, plans };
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
  expect(read.questions).toEqual([{ id: openQuestion, text: 'Can you check this?', answer: null, resolvedAt: null, answerAuthor: null, askedByAgent: false }]);
});

/**
 * A run's page names the questions its own agent attempts opened (ALX-3472): the link a run keeps is its attempt's own
 * edge, so a run reads its questions and never another run's, and a person's answer is the answer a later reader sees.
 */
test('a run reads the questions its own agent attempts opened, with the answer once a person gave one', async () => {
  await record('run-with-question', 'first', 'a value');
  const attempts = await owner.transaction('snapshot', async tx => await readSubjectsByValueIn(tx, AGENT_JOURNAL_ATTEMPT, 'run_name', 'run-with-question'));
  expect(attempts).toHaveLength(1);
  const attemptUid = attempts[0]!.uid;
  const link = (uid: string) => ({
    kind: AGENT_JOURNAL_QUESTION_ATTEMPT,
    from: { kind: 'question', uid, key: {} },
    to: { kind: AGENT_JOURNAL_ATTEMPT, uid: attemptUid, key: {} },
    ...source,
  });
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [], removals: [],
      edges: [link(openQuestion), link(answeredQuestion)],
    });
  });
  const question = { kind: 'question', text: 'question', answer: 'answer' } as const;
  const read = await owner.transaction('snapshot', async tx => await readRunQuestions(tx, 'run-with-question', question, contract));
  // The rows come in uid order, never in the order the fixture made them.
  const rows = read.map(row => [row.uid, row.text, row.answer, row.unit]).sort((left, right) => String(left[0]) < String(right[0]) ? -1 : 1);
  expect(rows).toEqual([
    [answeredQuestion, 'Which value is correct?', 'Use the second value.', 'write-page'],
    [openQuestion, 'Can you check this?', null, 'write-page'],
  ].sort((left, right) => String(left[0]) < String(right[0]) ? -1 : 1));
  // Another run of the same store opened no question of its own: the read never borrows one by its kind.
  expect(await owner.transaction('snapshot', async tx => await readRunQuestions(tx, 'run-without-question', question, contract))).toEqual([]);
});

/**
 * The questions of one unit generation are read whatever run asked them (ALX-3959): a run that inherited a producer's
 * generation shows the question that generation opened, and that question belongs to the earlier run's attempt — so the
 * read is by the unit's name and the generation it names, never by a run.
 */
test('the questions of one unit generation are read whatever run asked them', async () => {
  const question = { kind: 'question', text: 'question', answer: 'answer' } as const;
  await record('run-with-question', 'first', 'a value');
  const attempts = await owner.transaction('snapshot', async tx => await readSubjectsByValueIn(tx, AGENT_JOURNAL_ATTEMPT, 'run_name', 'run-with-question'));
  const attemptUid = attempts[0]!.uid;
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [], removals: [],
      edges: [openQuestion, answeredQuestion].map(uid => ({
        kind: AGENT_JOURNAL_QUESTION_ATTEMPT,
        from: { kind: 'question', uid, key: {} },
        to: { kind: AGENT_JOURNAL_ATTEMPT, uid: attemptUid, key: {} },
        ...source,
      })),
    });
  });
  for (const [unit, generation] of [['other-one', 1], ['other-two', 2]] as const) {
    await record(`run-${unit}`, 'first', 'a value', [], 0, 'en', undefined, unit, generation);
    const others = await owner.transaction('snapshot', tx => readSubjectsByValueIn(tx, AGENT_JOURNAL_ATTEMPT, 'run_name', `run-${unit}`));
    await owner.transaction('write', async tx => {
      await startupBinding(tx, contract, source.producer);
      await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edges: [{
        kind: AGENT_JOURNAL_QUESTION_ATTEMPT, from: { kind: 'question', uid: openQuestion, key: {} },
        to: { kind: AGENT_JOURNAL_ATTEMPT, uid: others[0]!.uid, key: {} }, ...source,
      }] });
    });
  }
  const measure = async (pairs: { unitId: string; generation: number }[]) => owner.transaction('snapshot', async tx => {
    let queries = 0;
    const counted = new Proxy(tx, { get(target, key, receiver) {
      if (key === 'query') return (...args: Parameters<typeof tx.query>) => { queries++; return tx.query(...args); };
      return Reflect.get(target, key, receiver);
    } });
    const result = await readGenerationsQuestions(counted, pairs, question, contract);
    return { queries, result };
  });
  const one = await measure([{ unitId: 'write-page', generation: 0 }]);
  const many = await measure([{ unitId: 'write-page', generation: 0 }, { unitId: 'other-one', generation: 1 }, { unitId: 'other-two', generation: 2 }]);
  expect(many.queries).toBe(one.queries);
  expect(many.result.get(JSON.stringify(['other-two', 2]))?.map(row => row.uid)).toContain(openQuestion);
  // The fixture's attempt is generation 0 of the unit, and its questions are read through the generation alone.
  const batch = await owner.transaction('snapshot', tx => readGenerationsQuestions(tx, [{ unitId: 'write-page', generation: 0 }, { unitId: 'write-page', generation: 1 }, { unitId: 'no-such-unit', generation: 0 }], question, contract));
  const held = batch.get(JSON.stringify(['write-page', 0])) ?? [];
  expect(held.map(row => [row.uid, row.text, row.answer]).sort((left, right) => String(left[0]) < String(right[0]) ? -1 : 1)).toEqual([
    [answeredQuestion, 'Which value is correct?', 'Use the second value.'],
    [openQuestion, 'Can you check this?', null],
  ].sort((left, right) => String(left[0]) < String(right[0]) ? -1 : 1));
  // A generation that unit never had answers with nothing, and so does a unit no attempt names: the generation bounds
  // the read as firmly as the unit does, so an answer is never borrowed from a neighbour.
  expect(batch.get(JSON.stringify(['write-page', 1]))).toBeUndefined();
  expect(batch.get(JSON.stringify(['no-such-unit', 0]))).toBeUndefined();
});

/**
 * A question is an agent's by the edge its attempt keeps, never by what its rows do or do not carry (ALX-3472; the
 * review's first finding): the two questions the fixture publishes carry no file of their own and are still nobody's
 * agent question until an attempt names them, and the Problems listing counts and lists exactly those an attempt asked.
 */
test('a question is an agent\'s by its attempt link, never by the absence of a file', async () => {
  const question = { kind: 'question', text: 'question', answer: 'answer', about: 'question-about' } as const;
  const beforeLink = await owner.transaction('snapshot', async tx => await readWaitingQuestions(tx, question, { contract, limit: 50 }));
  expect(beforeLink).toEqual({ open: [], closedRows: [], truncated: false });

  await record('run-with-question', 'first', 'a value');
  const attempts = await owner.transaction('snapshot', async tx => await readSubjectsByValueIn(tx, AGENT_JOURNAL_ATTEMPT, 'run_name', 'run-with-question'));
  const attemptUid = attempts[0]!.uid;
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [], removals: [],
      edges: [openQuestion, answeredQuestion].map(uid => ({
        kind: AGENT_JOURNAL_QUESTION_ATTEMPT,
        from: { kind: 'question', uid, key: {} },
        to: { kind: AGENT_JOURNAL_ATTEMPT, uid: attemptUid, key: {} },
        ...source,
      })),
    });
  });

  const waiting = await owner.transaction('snapshot', async tx => await readWaitingQuestions(tx, question, { contract, limit: 50 }));
  // The unanswered one is the row, the answered one is only counted, and the entity it asks about is a page, never a uid.
  expect(waiting.open.map(row => [row.uid, row.text, row.asked])).toEqual([[openQuestion, 'Can you check this?', { run: 'run-with-question', unit: 'write-page' }]]);
  expect(waiting.open[0]?.about).toEqual({ kind: 'demo.page', uid: questionOnly, key: 'question-only', label: 'question-only' });
  expect(waiting.closedRows.map(row => [row.uid, row.answer, row.about])).toEqual([[answeredQuestion, 'Use the second value.', null]]);
  expect(waiting.truncated).toBe(false);

  // The same fact reaches a page's journal: the question an attempt names is the agent's there too.
  const page = (await journal(questionOnly)).page;
  expect(page.questions).toMatchObject([{ id: openQuestion, askedByAgent: true }]);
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

async function mergePages() {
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
}

test('a merged page reads the alias’s fact and compares it with a later fact on the survivor', async () => {
  await record('run-alias', 'second', 'value from alias');
  await mergePages();
  expect((await journal(firstPage)).page.selectedRun).toBe('run-alias');
  expect((await journal(secondPage)).page.selectedRun).toBe('run-alias');
  await record('run-after-merge', 'first', 'value on survivor');
  expect((await journal(firstPage)).page.attempts[0]?.changes).toMatchObject([
    { field: 'description', language: 'en', before: 'value from alias', after: 'value on survivor' },
  ]);
});

async function recordRelations(runName: string, edges: readonly EdgeDraft[]) {
  const unitUid = newUid();
  await owner.transaction('write', async tx => {
    const { binding } = await startupBinding(tx, contract, source.producer);
    await initializeOperationScope(tx, contract, binding, newUid(), unitUid);
    bindWriteCapability(tx, binding);
    await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edges });
    await publishAgentJournal(tx, contract, binding, {
      attempt: { job: newUid(), jobAttempt: 1, unitGeneration: 0 },
      scope: { runName, unitName: 'relate-pages', unitUid, dropped: 0 },
      operationUid: binding.operationUid, entries: [],
    });
  });
}

test('a visible outgoing relation belongs to the source page’s journal', async () => {
  await recordRelations('run-relations', [{ kind: 'demo.references', from: page('first'), to: page('second'), ...source }]);
  const first = await executeGraphql(owner, { manifest, folder }, {
    query: 'query Journal($id: ID!) { pageJournal(id: $id) { selectedRun attempts { changes { relation field after } } } }',
    variables: { id: firstPage },
  });
  expect(first.body.errors).toBeUndefined();
  expect(first.body.data).toMatchObject({ pageJournal: { selectedRun: 'run-relations',
    attempts: [{ changes: [{ relation: 'demo.references', field: '$exists', after: 'true' }] }] } });
  expect((await journal(secondPage)).page.selectedRun).toBeNull();
});

test('the journal and entity lookup agree after an existence retraction in another language', async () => {
  const relation = { kind: 'demo.references', from: page('question-only'), to: page('second'), ...source };
  await recordRelations('run-localized-retraction', [relation]);
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, { vertices: [], removals: [], edgeRemovals: [relation] });
  });
  const read = async () => {
    const reply = await executeGraphql(owner, { manifest, folder }, {
      query: `query Visibility($source: ID!, $target: ID!) {
        entity(id: $target) { id }
        pageJournal(id: $source) { runs }
      }`,
      variables: { source: questionOnly, target: secondPage },
    });
    expect(reply.body.errors).toBeUndefined();
    return reply.body.data;
  };
  expect(await read()).toMatchObject({ entity: { id: secondPage }, pageJournal: { runs: ['run-localized-retraction'] } });
  await owner.transaction('write', async tx => {
    const { rows } = await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [secondPage]);
    await startupBinding(tx, contract, source.producer);
    await writeAssertion(tx, contract, { sort: 'vertex', kind: 'demo.page', subjectId: rows[0]!.id,
      property: '$exists', operation: 'retract', language: 'ru' });
  });
  expect(await read()).toMatchObject({ entity: null, pageJournal: { runs: [] } });
});

test('outgoing relation visibility uses one indexed batch for targets and their merge aliases', async () => {
  const targets = Array.from({ length: 120 }, (_, index) => `target-${String(index).padStart(3, '0')}`);
  const hidden = 'hidden-target';
  const relation = (to: ReturnType<typeof page> | ReturnType<typeof file>, note: string) =>
    ({ kind: 'demo.references', from: page('question-only'), to, values: { note }, ...source });
  const aliasRelation = relation(page('second'), 'merged alias');
  const hiddenRelation = relation(page(hidden), 'hidden');
  const fileRelation = relation(file('public.ts'), 'file target');
  const notes = (read: Awaited<ReturnType<typeof journal>>) => read.page.attempts[0]?.changes
    .filter(change => change.field === 'note').map(change => change.after).sort();

  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [...targets, hidden].map(name => ({ ...page(name), ...source, values: {} })), removals: [],
    });
  });
  await recordRelations('run-small', [aliasRelation]);
  await mergePages();
  const survivor = await owner.transaction('write', async tx => {
    const { rows } = await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [firstPage]);
    await startupBinding(tx, contract, source.producer);
    await writeAssertion(tx, contract, { sort: 'vertex', kind: 'demo.page', subjectId: rows[0]!.id,
      property: '$exists', operation: 'retract' });
    return Number(rows[0]!.id);
  });
  await journal(questionOnly); // Warm the template cache for both measurements.
  const small = await journal(questionOnly);
  expect(notes(small)).toEqual(['merged alias']);

  await recordRelations('run-large', [...targets.map(name => relation(page(name), name)), hiddenRelation, fileRelation]);
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [], removals: [], edgeRemovals: [hiddenRelation],
    });
    await publishGraphDrafts(tx, contract, {
      vertices: [],
      removals: [{ ...page(hidden), producer: source.producer, selectedFields: ['$exists'] }],
    });
  });
  const large = await journal(questionOnly, {}, [firstPage, survivor]);
  expect(large.page.selectedRun).toBe('run-large');
  expect(notes(large)).toEqual(['file target', ...targets]);
  expect(notes(await journal(questionOnly, { run: 'run-small' }))).toEqual(['merged alias']);
  expect(large.queries).toBe(small.queries);
  expect(large.plans.some(node => node['Subplan Name'] === 'CTE target_assertions')).toBe(false);
  // The batch probes the attachment index for every target and the alias.
  expect(large.plans.some(node => node['Relation Name'] === 'edge' &&
    node['Index Cond']?.includes('to_node') && node['Actual Loops'] === targets.length + 4)).toBe(true);
});

test('a Git removal hides the path while the file entity and read card remain', async () => {
  await record('run-read', 'first', 'changed fact', [
    { kind: 'tool-call', tool: 'read_file', state: 'completed', assertionUid: removedFact },
  ]);
  expect((await journal(firstPage)).page.attempts[0]?.entries).toMatchObject([{ path: 'removed-marker.ts' }]);
  const removedAt = '2026-01-01T00:00:00Z';
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    // The Git producer publishes a file with a removal timestamp instead of retracting its existence.
    await publishGraphDrafts(tx, contract, {
      vertices: [{ ...file('removed-marker.ts'), ...source, values: { removed_at: removedAt } }], removals: [],
    });
  });
  const historical = await executeGraphql(owner, { manifest, folder }, {
    query: 'query File($id: ID!) { entity(id: $id) { id ... on KindCodeFile { removedAt } } }',
    variables: { id: removedFile },
  });
  expect(historical.body.errors).toBeUndefined();
  expect(historical.body.data).toMatchObject({ entity: { id: removedFile, removedAt: new Date(removedAt).toISOString() } });
  const { page: read } = await journal(firstPage);
  expect(read.attempts[0]?.entries).toMatchObject([{ position: 0, kind: 'tool-call', tool: 'read_file', path: null }]);
  expect(JSON.stringify(read)).not.toContain('removed-marker.ts');
  expect(JSON.stringify(read)).not.toContain(removedFile);
});

test('an expired value in a nearer context still shadows the parent in a fact diff', async () => {
  await record('run-parent', 'first', 'A');
  const context = Number(await owner.transaction('write', tx => pinContext(tx, '1', 'journal-valid-time')));
  const recorded = Date.now();
  const day = 24 * 60 * 60 * 1_000;
  const at = (days: number) => new Date(recorded + days * day).toISOString();
  await record('run-child', 'first', 'B', [], 0, 'en', {
    context, from: at(1), to: at(2),
  });
  const validAt = at(3);
  const before = await executeGraphql(owner, { manifest, folder }, {
    query: 'query Page($id: ID!, $context: Int, $validAt: DateTime) { entity(id: $id, context: $context, validAt: $validAt) { ... on KindDemoPage { description } } }',
    variables: { id: firstPage, context, validAt },
  });
  expect(before.body.errors).toBeUndefined();
  expect(before.body.data).toMatchObject({ entity: { description: null } });
  await record('run-next-child', 'first', 'C', [], 0, 'en', { context, from: validAt });
  const { page: read } = await journal(firstPage, { context, validAt });
  expect(read.selectedRun).toBe('run-next-child');
  expect(read.attempts[0]?.changes).toEqual([
    { field: 'description', language: 'en', operation: 'ASSERT', before: null, after: 'C' },
  ]);
});

test('the compact diff keeps edits near the end of a long value', async () => {
  const shared = 'shared context '.repeat(30);
  await record('run-long-before', 'first', `${shared}before ending`);
  await record('run-long-after', 'first', `${shared}after ending`);
  const read = (await journal(firstPage)).page.attempts[0]?.changes[0];
  expect(read).toEqual({
    field: 'description', language: 'en', operation: 'ASSERT',
    before: expect.stringMatching(/^….+before ending$/u), after: expect.stringMatching(/^….+after ending$/u),
  });
  expect(String(read?.before).length).toBeLessThanOrEqual(240);
  expect(String(read?.after).length).toBeLessThanOrEqual(240);
});

test('300 distinct file targets use the indexed assertion attachments after a merge', async () => {
  await mergePages();
  const paths = Array.from({ length: 300 }, (_, index) => `target-${String(index).padStart(3, '0')}.ts`);
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, source.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: paths.map(path => ({ ...file(path), ...source, values: { blob: 'blob' } })), removals: [],
    });
  });
  const targets = await owner.run(async tx => {
    const { rows } = await tx.query<{ id: string; uid: string; path: string }>(
      "SELECT id::text,uid::text,key->>'path' AS path FROM node WHERE key->>'path'=ANY($1::text[]) ORDER BY key->>'path' COLLATE \"C\"", [paths]);
    const facts = await loadAssertions(tx, 'vertex', 'code.file', ['blob'], rows.map(row => Number(row.id)));
    const bySubject = new Map(facts.map(fact => [fact.subjectId, fact.id]));
    return rows.map(row => ({ ...row, fact: bySubject.get(Number(row.id))! }));
  });
  const entries = targets.map(({ fact }): AgentJournalEntry => ({
    kind: 'tool-call', tool: 'read_file', state: 'completed', assertionUid: fact,
  }));
  await record('run-small', 'first', 'value with one read', entries.slice(0, 1));
  await journal(firstPage); // Warm the template cache for both measurements.
  const small = await journal(firstPage);
  await record('run-large', 'first', 'value with all reads', entries);
  const sample = targets[0]!;
  const large = await journal(firstPage, {}, [sample.uid, Number(sample.id)]);
  expect(large.page.attempts[0]?.entries.map(entry => entry.path)).toEqual(paths);
  expect(large.queries).toBe(small.queries);
  expect(large.plans.some(node => node['Subplan Name'] === 'CTE target_assertions')).toBe(false);
  expect(large.plans.some(node => node['Relation Name'] === 'edge' &&
    node['Index Cond']?.includes('to_node') && node['Actual Loops'] === paths.length)).toBe(true);
});

test('free question text is the identity across units, and duplicate lookups bypass the attempt quota', async () => {
  const queue = await createPgBossQueue({ owner, supervise: false });
  const declaration = { name: 'agent-question', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
  await prepareQueueSchema(owner, { declarations: [declaration] });
  await queue.declare(declaration);
  const openAttempt = async () => {
    const runUid = newUid(), unitUid = newUid();
    await queue.enqueue({ queue: declaration.name, data: { unitUid } });
    const [job] = await queue.claim({ queue: declaration.name });
    const { binding } = await owner.transaction('write', tx => startupBinding(tx, contract, source.producer));
    await owner.transaction('write', tx => initializeOperationScope(tx, contract, binding, runUid, unitUid));
    const host = createOperationHost({ owner, queue, job: job!, contract, capability: binding, runUid, unitUid });
    return { host, job: job!, unitUid };
  };
  const attempt = await openAttempt();
  const otherAttempt = await openAttempt();
  const scope = { kind: 'demo.page', agentId: 'fixture-agent', textField: 'question', allows: () => true };
  const ask = (text: string, held = attempt, allows = scope.allows) =>
    held.host.openTextQuestion(firstPage, text, { ...scope, allows });
  const first = await ask('Can I cite café?');
  expect(first?.status).toBe('opened');
  if (first === undefined || !('uid' in first)) throw new Error('The question was not written');
  const attributed = await owner.transaction('snapshot', async tx => {
    const { rows: [question] } = await tx.query<{ id: number }>('SELECT id FROM node WHERE uid=$1::uuid', [first.uid]);
    const [assertion] = await loadAssertions(tx, 'vertex', 'question', ['question'], [question!.id]);
    return tx.query<{ unit: string }>(`
      SELECT unit.uid::text AS unit
      FROM edge link
      JOIN node operation ON operation.id=link.from_node
      JOIN node unit ON unit.id=link.to_node
      WHERE operation.uid=$1::uuid AND link.entity_id=(SELECT id FROM entity WHERE name='system.operation-unit')
    `, [assertion!.operationUid]);
  });
  expect(attributed.rows).toEqual([{ unit: attempt.unitUid }]);
  await owner.transaction('write', async tx => {
    await startupBinding(tx, contract, answerer.producer);
    await publishGraphDrafts(tx, contract, {
      vertices: [{ kind: 'question', uid: first.uid, key: {}, ...answerer, values: { answer: 'Yes.', resolved_at: '2026-01-01T00:00:00Z' } }],
      removals: [],
    });
  });
  expect(await ask('  Can I cite café? ', otherAttempt)).toEqual({ status: 'exists', uid: first.uid });
  expect(await ask('Can I cite café?', otherAttempt, () => false)).toBeUndefined();
  expect(await ask('é'.repeat(513), otherAttempt)).toEqual({ status: 'invalid' });
  expect(await ask(' \u0007 ', otherAttempt)).toEqual({ status: 'invalid' });
  for (let index = 0; index < 9; index++) {
    expect(await ask(`What is evidence number ${index}?`)).toMatchObject({ status: 'opened' });
  }
  expect(await ask('Another question?')).toEqual({ status: 'quota' });
  expect(await ask('Can I cite café?')).toEqual({ status: 'exists', uid: first.uid });
  await queue.complete(declaration.name, attempt.job);
  await expect(ask('Can I cite café?')).rejects.toThrow('ATTEMPT_STALE');
  await queue.stop();
  const read = await journal(firstPage);
  expect(read.page.questions.find(question => question.id === first.uid)).toMatchObject({
    text: 'Can I cite café?', answer: 'Yes.', resolvedAt: '2026-01-01T00:00:00.000Z',
  });
}, 120_000);
