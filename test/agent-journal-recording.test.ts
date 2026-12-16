/**
 * The provenance of a fact (madarch-47vw.1, the contract's rule 1): an operation a claimed attempt writes names that
 * attempt, and a returned receipt re-attributes nothing — not the operation it answered, and not the attempt of the
 * claim that found it. The attempt's key is the unit generation and the claim's own `job.id`/`attempt` pair, so a
 * retry of the same generation is a second attempt and never the same one.
 *
 * The attempt stands in the same transaction as the operation: a reader that asks where a fact came from either finds
 * both or neither, and a crash between them cannot leave an operation attributed to a claim that never wrote it.
 */
import { expect, test } from 'bun:test';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { EMPTY_CONTRACT, generatedTableName } from '../src/graph/contract.js';
import { agentJournalAttemptUid, agentJournalEntryUid } from '../src/graph/agent-journal.js';
import { createOperationHost, initializeOperationScope, readUnitOperationFacts, readUnitSubmissionReceipts } from '../src/graph/operation-host.js';
import { loadAssertions } from '../src/graph/assertion-read.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { pluginGraphValues } from '../src/graph/plugin-turns.js';
import { answerPluginGraphQuery, pluginGraphAnswerer, trackedPluginAnswerer } from '../src/fill/plugin-turns.js';
import { answerMembership } from '../src/fill/read-record.js';
import { bindWriteCapability, publishGraphDrafts, type GraphDrafts } from '../src/graph/write.js';
import { newUid } from '../src/graph/uid.js';
import type { ClaimedJob } from '../src/fill/queue.js';

const declaration = { name: 'journal-recording', leaseSeconds: 60, retries: 1, retryDelaySeconds: 0, retryBackoff: false };

/** Every operation and the attempt it names, in code point order of the operation's uid. */
async function provenance(owner: TestDatabaseOwner): Promise<{ operation: string; attempt: string; job: string; jobAttempt: number; generation: number }[]> {
  return await owner.transaction('snapshot', async tx => {
    const rows = (await tx.query<{ operation: string; attempt: string; attempt_id: string }>(`
      SELECT operation.uid::text AS operation, attempt.uid::text AS attempt, attempt.id::text AS attempt_id
      FROM edge e
      JOIN entity ekind ON ekind.id=e.entity_id AND ekind.name='system.agent-journal-operation-attempt'
      JOIN node operation ON operation.id=e.from_node
      JOIN node attempt ON attempt.id=e.to_node
      ORDER BY operation.uid::text COLLATE "C"`)).rows;
    const subjects = [...new Set(rows.map(row => Number(row.attempt_id)))].sort((left, right) => left - right);
    const fields = new Map<number, Record<string, unknown>>();
    if (subjects.length > 0) {
      for (const assertion of await loadAssertions(tx, 'vertex', 'system.agent-journal-attempt', ['unit_generation', 'job', 'job_attempt'], subjects)) {
        const held = fields.get(assertion.subjectId) ?? {};
        held[assertion.property] = assertion.value;
        fields.set(assertion.subjectId, held);
      }
    }
    return rows.map(row => ({
      operation: row.operation, attempt: row.attempt,
      job: String(fields.get(Number(row.attempt_id))?.job), jobAttempt: Number(fields.get(Number(row.attempt_id))?.job_attempt),
      generation: Number(fields.get(Number(row.attempt_id))?.unit_generation),
    }));
  });
}

async function attempts(owner: TestDatabaseOwner): Promise<string[]> {
  return (await owner.transaction('snapshot', async tx => (await tx.query<{ uid: string }>(`
    SELECT n.uid::text AS uid FROM node n JOIN entity k ON k.id=n.entity_id
    WHERE k.name='system.agent-journal-attempt' ORDER BY n.uid::text COLLATE "C"`)).rows.map(row => row.uid)));
}

test('agent submission names its claim after a clock rollback, and a retry is another attempt of the same generation', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await prepareQueueSchema(owner, { declarations: [declaration] });
    await queue.declare(declaration);
    await queue.enqueue({ queue: declaration.name, data: {} });
    const firstClaim = (await queue.claim({ queue: declaration.name }))[0]!;
    const { binding } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, 'fixture.journal'));
    const runUid = newUid(), unitUid = newUid();
    await owner.transaction('write', async tx => {
      await tx.query('CREATE SCHEMA journal_clock');
      await tx.query(`CREATE FUNCTION journal_clock.transaction_timestamp() RETURNS timestamptz LANGUAGE sql STABLE AS $$
        SELECT pg_catalog.transaction_timestamp() + interval '1 day' $$`);
      await tx.query('SET LOCAL search_path TO journal_clock, pg_catalog, public');
      await initializeOperationScope(tx, EMPTY_CONTRACT, binding, runUid, unitUid);
    });
    const hostOf = (job: ClaimedJob) => createOperationHost({ owner, queue, job, contract: EMPTY_CONTRACT, capability: binding, runUid, unitUid });
    const first = hostOf(firstClaim);

    await first.execute({ key: 'producer-scope', request: {} }, async () => null);
    expect(await attempts(owner)).toEqual([]);

    const rejection = { key: 'facts', request: { submission: { vertices: [{ key: {} }] } }, agentSubmission: true } as const;
    const rejected = { written: 0, items: [{ factId: 'fixture-fact', status: 'rejected' }], confirmationOrder: 2 };
    const saveRejection = async () => ({ written: 0, items: rejected.items });
    const unexpectedWrite = async (): Promise<Omit<typeof rejected, 'confirmationOrder'>> => {
      throw new Error('a receipt replay ran the writer');
    };
    // A parseable batch can produce a durable acknowledgement without publishing any application facts.
    expect(await first.execute(rejection, saveRejection)).toEqual(rejected);
    expect(await readUnitOperationFacts(owner, unitUid)).toBe(0);
    expect(await attempts(owner)).toHaveLength(1);
    const written = await provenance(owner);
    expect(written).toHaveLength(1);
    expect(written[0]!.job).toBe(firstClaim.id);
    expect(written[0]!.jobAttempt).toBe(firstClaim.attempt);

    // The same receipt under the same claim answers without writing anything, the attempt included.
    expect(await first.execute(rejection, unexpectedWrite)).toEqual(rejected);
    expect(await attempts(owner)).toHaveLength(1);
    expect((await provenance(owner))[0]!.attempt).toBe(written[0]!.attempt);

    // The retry is the same job handed out again: the same unit, the same generation, a new claim.
    expect(await queue.fail(declaration.name, firstClaim, 'the fixture attempt ends so the queue hands the job out again')).toBe('retry');
    await owner.run(tx => tx.query('UPDATE pgboss.job SET start_after=clock_timestamp() WHERE id=$1::uuid', [firstClaim.id]));
    const secondClaim = (await queue.claim({ queue: declaration.name }))[0]!;
    expect(secondClaim.id).toBe(firstClaim.id);
    expect(secondClaim.attempt).toBe(firstClaim.attempt + 1);
    const second = hostOf(secondClaim);

    // The same receipt found by the NEXT claim re-attributes nothing: no second attempt, and no second link.
    await expect(first.execute(rejection, unexpectedWrite)).rejects.toThrow('ATTEMPT_STALE');
    expect(await second.execute(rejection, unexpectedWrite)).toEqual(rejected);
    expect(await attempts(owner)).toHaveLength(1);
    expect(await provenance(owner)).toHaveLength(1);
    expect((await provenance(owner))[0]!.attempt).toBe(written[0]!.attempt);
    expect((await provenance(owner))[0]!.job).toBe(firstClaim.id);

    // A new fact write by the next claim is a new operation of a new attempt; the settled one keeps its own.
    const correction = { key: 'more', request: { submission: { vertices: [{ key: { name: 'fixed' }, factId: 'fixture-fact' }, { key: {} }] } }, agentSubmission: true } as const;
    await expect(second.execute(correction, async () => { throw new Error('before commit'); })).rejects.toThrow('before commit');
    expect(await provenance(owner)).toHaveLength(1);
    const corrected = await second.execute(correction, async () => ({ written: 1, acceptedFacts: 1 }));
    expect(corrected).toMatchObject({ written: 1, confirmationOrder: 3 });
    expect(await second.execute(rejection, unexpectedWrite)).toEqual(rejected);
    expect(await readUnitOperationFacts(owner, unitUid)).toBe(1);
    expect(await readUnitSubmissionReceipts(owner, unitUid)).toEqual(expect.arrayContaining([
      { request: rejection.request, answer: rejected },
      { request: correction.request, answer: corrected },
    ]));
    const all = await provenance(owner);
    expect(await attempts(owner)).toHaveLength(2);
    expect(all).toHaveLength(2);
    const later = all.find(row => row.attempt !== written[0]!.attempt)!;
    expect(later.job).toBe(secondClaim.id);
    expect(later.jobAttempt).toBe(secondClaim.attempt);
    expect(all.find(row => row.operation === written[0]!.operation)!.attempt).toBe(written[0]!.attempt);
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);

test('the turn’s journal is a best effort: it lands while the claim holds the unit and writes nothing once it is lost', async () => {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await prepareQueueSchema(owner, { declarations: [declaration] });
    await queue.declare(declaration);
    await queue.enqueue({ queue: declaration.name, data: {} });
    const claim = (await queue.claim({ queue: declaration.name }))[0]!;
    const { binding } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, 'fixture.journal-entries'));
    const runUid = newUid(), unitUid = newUid();
    await owner.transaction('write', tx => initializeOperationScope(tx, EMPTY_CONTRACT, binding, runUid, unitUid));
    const hostOptions = { owner, queue, job: claim, contract: EMPTY_CONTRACT, capability: binding, runUid, unitUid };
    const host = createOperationHost(hostOptions);
    const entries = async (): Promise<{ position: number; kind: string; state: string | null; tool: string | null; label: string | null }[]> => await owner.transaction('snapshot', async tx => {
      const subjects = (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='system.agent-journal-entry'`)).rows.map(row => Number(row.id));
      if (subjects.length === 0) return [];
      const fields = new Map<number, Record<string, unknown>>();
      for (const assertion of await loadAssertions(tx, 'vertex', 'system.agent-journal-entry', ['position', 'kind', 'state', 'tool', 'label'], subjects)) {
        const held = fields.get(assertion.subjectId) ?? {};
        held[assertion.property] = assertion.value;
        fields.set(assertion.subjectId, held);
      }
      return [...fields.values()].map(held => ({
        position: Number(held.position), kind: String(held.kind), state: held.state === null ? null : String(held.state),
        tool: held.tool === null ? null : String(held.tool), label: held.label === null ? null : String(held.label),
      })).sort((left, right) => left.position - right.position);
    });

    await host.writeAgentJournal({ dropped: 2, entries: [
      { kind: 'tool-call', tool: 'graph_query', state: 'completed' },
      { kind: 'plan-step', label: 'Submit facts', state: 'in_progress' },
    ] });
    expect(await entries()).toEqual([
      { position: 0, kind: 'tool-call', state: 'completed', tool: 'graph_query', label: null },
      { position: 1, kind: 'plan-step', state: 'in_progress', tool: null, label: 'Submit facts' },
    ]);
    const loseBeforeCommit = Object.create(queue) as typeof queue;
    let fenced = false;
    loseBeforeCommit.fence = async () => { fenced = true; return false; };
    await createOperationHost({ ...hostOptions, queue: loseBeforeCommit }).writeAgentJournal({
      dropped: 99, entries: [{ kind: 'tool-call', tool: 'submit_result', state: 'completed' }],
    });
    expect(fenced).toBe(true);
    expect(await entries()).toHaveLength(2);
    expect((await entries())[0]?.tool).toBe('graph_query');

    await host.execute({ key: 'complete', request: {}, completion: { output: {}, enqueue: [] } }, async () => null);
    const dropped = await owner.transaction('snapshot', async tx => {
      const subjects = (await tx.query<{ id: string }>(`SELECT n.id::text AS id FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name='system.agent-journal-attempt'`)).rows.map(row => Number(row.id));
      return (await loadAssertions(tx, 'vertex', 'system.agent-journal-attempt', ['dropped'], subjects, { currentValues: true })).filter(row => row.selected).map(row => row.value);
    });
    expect(dropped).toEqual([2]);
    expect(await attempts(owner)).toEqual([agentJournalAttemptUid({ unitGeneration: 0, job: claim.id, jobAttempt: claim.attempt })]);
    expect(await provenance(owner)).toEqual([]);
    expect(await owner.transaction('snapshot', tx => queue.isActive(claim, tx))).toBe(false);
    await host.writeAgentJournal({ dropped: 0, entries: [{ kind: 'tool-call', tool: 'submit_result', state: 'completed' }] });
    expect((await entries())[0]?.tool).toBe('graph_query');
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);

test('a file can retire before or after its reading card is published', async () => {
  const fileKind = 'fixture.file';
  const contract = {
    ...EMPTY_CONTRACT,
    vertex: [{
      name: fileKind, table: generatedTableName(fileKind, 'vertex'), key: ['path'], capability: 'fixture',
      fields: [{ name: 'path', type: 'text' }, { name: 'blob', type: 'text' }] as const,
    }],
  };
  const owner = await createTestDatabaseOwner({ graphContract: contract, authenticated: false });
  const queue = await createPgBossQueue({ owner, supervise: false });
  try {
    await prepareQueueSchema(owner, { declarations: [declaration] });
    await queue.declare(declaration);
    await queue.enqueue({ queue: declaration.name, data: {} });
    const [job] = await queue.claim({ queue: declaration.name });
    const { binding } = await owner.transaction('write', tx => startupBinding(tx, contract, 'fixture.file-reads'));
    const runUid = newUid(), unitUid = newUid();
    await owner.transaction('write', tx => initializeOperationScope(tx, contract, binding, runUid, unitUid));
    const host = createOperationHost({ owner, queue, job: job!, contract, capability: binding, runUid, unitUid });
    const source = { producer: binding.sourceUid, producerVersion: binding.contractVersion };
    const files = ['before.ts', 'after.ts'].map(path => ({ kind: fileKind, key: { path }, ...source }));
    const publish = async (drafts: GraphDrafts) => await owner.transaction('write', async tx => {
      bindWriteCapability(tx, binding);
      await publishGraphDrafts(tx, contract, drafts);
    });
    await publish({ vertices: files.map(file => ({ ...file, values: { blob: 'fixture-blob' } })), removals: [] });
    const manifest = {
      file: 'fixture', roles: new Map(), properties: new Map(), kinds: new Map(), groups: new Map(),
      excludeDocuments: [], ignoreBlocks: [], findings: [],
    };
    const answerer = pluginGraphAnswerer({ owner, manifest, contract });
    const tracked: { query: string; membership: string }[] = [];
    const replay = (query: string) => answerPluginGraphQuery(answerer, query);
    const reader = trackedPluginAnswerer({ query: async query => {
      const rows = await replay(query);
      tracked.push({ query, membership: answerMembership(query, rows) });
      return rows;
    } });
    const facts = [];
    for (const file of files) facts.push(await reader.valueWithAssertion!(file.kind, file.key, 'blob'));
    const entries = facts.map(fact => {
      if (fact.assertionUid === undefined) throw new Error('fixture blob has no assertion');
      return { kind: 'tool-call' as const, tool: 'read_file', state: 'completed' as const, assertionUid: fact.assertionUid };
    });
    const before = tracked[0]!;
    expect(answerMembership(before.query, await replay(before.query))).toBe(before.membership);
    await publish({ vertices: [{ ...files[0]!, values: { blob: 'updated-blob' } }], removals: [] });
    const updated = await replay(before.query);
    expect(updated).toEqual([{ value: 'updated-blob', assertionUid: expect.any(String) }]);
    expect(answerMembership(before.query, updated)).not.toBe(before.membership);
    const unchanged = tracked[1]!;
    expect(answerMembership(unchanged.query, await replay(unchanged.query))).toBe(unchanged.membership);
    await publish({ vertices: [], removals: [files[0]!] });
    await host.writeAgentJournal({ entries, dropped: 0 });
    await publish({ vertices: [], removals: [files[1]!] });
    const visible = await pluginGraphValues(owner, contract, fileKind, 'blob', files);
    expect(visible).toEqual([{ ok: true, value: null }, { ok: true, value: null }]);
    const retained = await owner.transaction('snapshot', async tx => (await tx.query<{ entry: string; assertion: string }>(`
      SELECT origin.uid::text AS entry, target.uid::text AS assertion FROM edge e JOIN entity k ON k.id=e.entity_id
      JOIN node origin ON origin.id=e.from_node JOIN node target ON target.id=e.to_node
      WHERE k.name='system.agent-journal-entry-assertion'`)).rows);
    const attempt = agentJournalAttemptUid({ unitGeneration: 0, job: job!.id, jobAttempt: job!.attempt });
    expect(new Map(retained.map(row => [row.entry, row.assertion]))).toEqual(new Map(entries.map((entry, index) =>
      [agentJournalEntryUid(attempt, index), entry.assertionUid])));
  } finally {
    await queue.stop();
    await owner.close();
  }
}, 60_000);
