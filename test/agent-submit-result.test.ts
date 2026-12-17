/**
 * The typed `submit_result` tool (plan ALX-2178, PR 1, sections 3 and 4): batches of facts that are committed by the
 * one writer before their `ack` is written, an idempotent receipt per payload, one explicit final marker, and the
 * places of the entries a batch could not take.
 *
 * These cases stand at the tool, with the writer stubbed by its own answer: the write itself, the receipt in the
 * graph and the run fence are the writer's own cases (`test/agent-fill-cli.test.ts`,
 * `test/alx-1114-owner-reconcile.test.ts`), and what is proven here is the contract the agent reads.
 */
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { SubmissionRefused, SUBMISSION_MESSAGE_BYTES, createAgentSubmission, type AgentSubmissionHost } from '../src/fill/agent-submit.js';
import { DEFAULT_HOST_LIMITS } from '../src/plugin/host-limits.js';
import { PLUGIN_MESSAGE_BYTES } from '../src/plugin-sdk.js';
import type { PluginContractDeclaration, PluginFactsOperation } from '../src/plugin/protocol.js';

const content = 'first\nsecond';
const evidenceTarget = { kind: 'fixture.evidence', key: { digest: createHash('sha256').update(content).digest('hex') } };
const outputs: PluginContractDeclaration = {
  vertices: [{ kind: 'summary', key: ['id'], fields: [{ name: 'title', type: 'text', required: false, meaning: 'the title', example: 'A' }] }],
  edges: [{ kind: 'summary.related', from: 'summary', to: 'summary', cardinality: { from: 'many', to: 'many' }, labels: { en: { out: 'relates to', in: 'related from' }, ru: { out: 'ссылается на', in: 'упоминается в' } } }],
};
const evidenceContracts = [{ name: 'fixture.evidence', evidence: { immutable: true as const, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' as const } }];
const vertex = { kind: 'summary', key: { id: 'a' }, values: { title: 'A' }, evidence: { target: evidenceTarget, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } };
const removal = { kind: 'summary', key: { id: 'a' } };
const edgeRemoval = { kind: 'summary.related', from: removal, to: { kind: 'summary', key: { id: 'b' } } };

/** One submission over a writer that answers as the graph's does: every payload once, and its own receipt after that. */
function setup(extra: Partial<AgentSubmissionHost> = {}) {
  const order: string[] = [];
  const committed: PluginFactsOperation[] = [];
  const receipts = new Set<string>();
  const host: AgentSubmissionHost = {
    unitId: 'unit',
    outputs,
    evidenceContracts,
    readValue: async (kind, key, field) => kind === 'fixture.evidence' && key['digest'] === evidenceTarget.key.digest && field === 'content' ? content : null,
    commit: async (operation) => {
      const payload = JSON.stringify(operation);
      if (receipts.has(payload)) { order.push('duplicate'); return { receipt: `receipt-${String(committed.length - 1)}`, written: 1, duplicate: true }; }
      receipts.add(payload);
      committed.push(operation);
      order.push('commit');
      return { receipt: `receipt-${String(committed.length - 1)}`, written: (operation.vertices?.length ?? 0) + (operation.edges?.length ?? 0) + (operation.removals?.length ?? 0) + (operation.edgeRemovals?.length ?? 0), duplicate: false };
    },
    ...extra,
  };
  const submission = createAgentSubmission(host);
  return { host, submission, order, committed };
}

describe('submit_result commits a batch before its ack', () => {
  test('a rejected row with an end leaves accepted facts and the unit open for correction', async () => {
    const ends: unknown[] = [];
    const { submission, committed } = setup({
      durableBatches: true,
      async commit(operation, batch) {
        committed.push(operation);
        ends.push(batch?.end);
        return { receipt: String(committed.length), written: operation.vertices?.length ?? 0, duplicate: false, items: batch?.items };
      },
    });
    const result = await submission.submit({ vertices: [vertex, { ...vertex, kind: 'other' }], end: { state: 'complete' } });
    expect(result.answer).toMatchObject({ committed: 1, items: [{ status: 'accepted' }, { status: 'rejected' }] });
    expect(ends).toEqual([undefined]);
    expect(submission.read().vertices).toHaveLength(1);
    const factId = (result.answer as { items: { factId: string }[] }).items[1]!.factId;
    const corrected = { ...vertex, key: { id: 'b' }, factId };
    await submission.submit({ vertices: [corrected] });
    await submission.submit({ end: { state: 'complete' } });
    expect(ends[2]).toEqual({ state: 'complete' });
  });
  test('the ack is written only after the writer committed, and the batch reads back at once', async () => {
    const { submission, order, committed } = setup();
    const answer = await submission.submit({ vertices: [vertex] });
    expect(answer.isError).toBe(false);
    // The writer ran before the answer: a batch the agent was told about is one a later read already sees, never a
    // buffer waiting for `end_turn`.
    expect(order).toEqual(['commit']);
    expect(committed).toHaveLength(1);
    expect(committed[0]!.vertices).toEqual([vertex as never]);
    expect(submission.read().vertices).toEqual([vertex as never]);
    expect(answer.answer).toMatchObject({ receipt: 'receipt-0', committed: 1, duplicate: false });
  });

  test('an identical resubmit answers the standing receipt, writes nothing and does not advance the progress seam', async () => {
    const seen: string[] = [];
    const { submission, order, committed } = setup({ onFactBatchCommitted: () => seen.push('checkpoint') });
    const first = await submission.submit({ vertices: [vertex] });
    const second = await submission.submit({ vertices: [vertex] });
    // The second call never reaches the writer: the batch it states stands under the receipt the first one wrote.
    expect(order).toEqual(['commit']);
    expect(committed).toHaveLength(1);
    expect(second.answer).toMatchObject({ duplicate: true });
    // One receipt, one checkpoint: a retry after a lost answer is no second write and no second progress.
    expect(first.answer).toMatchObject({ receipt: 'receipt-0' });
    expect(second.answer).toMatchObject({ receipt: 'receipt-0' });
    expect(seen).toEqual(['checkpoint']);
  });

  test('adding a problem to a submitted batch keeps the problem and does not restate its facts', async () => {
    const { submission, committed } = setup();
    const problem = { path: 'docs/b.md', line: 1, message: 'unreadable' };
    await submission.submit({ vertices: [vertex] });
    const answer = await submission.submit({ vertices: [vertex], problems: [problem] });
    expect(answer.answer).toMatchObject({ duplicate: false });
    expect(answer.answer).not.toHaveProperty('dropped');
    expect(submission.read().problems).toEqual([problem]);
    expect(committed).toHaveLength(1);
  });

  test('retrying a partially accepted batch repeats its dropped entries and receipt', async () => {
    const { submission, committed } = setup();
    const batch = { vertices: [{ ...vertex, kind: 'other' }, vertex] };
    const [first, retry] = await Promise.all([submission.submit(batch), submission.submit(batch)]);
    expect(first.answer).toMatchObject({ receipt: 'receipt-0', dropped: [expect.stringContaining('vertices[0]')] });
    expect(retry.answer).toEqual({ ...(first.answer as Record<string, unknown>), duplicate: true });
    expect(committed).toHaveLength(1);
    expect(submission.read().dropped).toHaveLength(1);
  });

  test('different requests in flight get separate receipts and fact IDs', async () => {
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const written: PluginFactsOperation[] = [];
    const { submission } = setup({
      durableBatches: true,
      async commit(operation, batch) {
        const receipt = String(written.push(operation));
        if (receipt === '1') {
          entered.resolve();
          await proceed.promise;
        }
        return { receipt, written: 1, duplicate: false, items: batch!.items };
      },
    });
    const other = { ...vertex, key: { id: 'b' } };
    const first = submission.submit({ vertices: [vertex] });
    await entered.promise;
    const second = submission.submit({ vertices: [other] });
    proceed.resolve();
    const [one, two] = await Promise.all([first, second]);
    const a = one.answer as { receipt: string; items: { factId: string; status: string }[] };
    const b = two.answer as typeof a;
    expect(a.items[0]?.status).toBe('accepted');
    expect(b.items[0]?.status).toBe('accepted');
    expect(a.receipt).not.toBe(b.receipt);
    expect(a.items[0]?.factId).not.toBe(b.items[0]?.factId);
    expect(written).toEqual([{ vertices: [vertex] }, { vertices: [other] }]);
  });

  test('two in-flight corrections cannot replace the first correction that commits', async () => {
    const entered = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const written: PluginFactsOperation[] = [];
    const { submission } = setup({
      durableBatches: true,
      async commit(operation, batch) {
        if (operation.vertices !== undefined) {
          written.push(operation);
          entered.resolve();
          await proceed.promise;
        }
        return { receipt: String(written.length), written: operation.vertices?.length ?? 0, duplicate: false, items: batch!.items };
      },
    });
    const refusal = await submission.submit({ vertices: [{ ...vertex, key: {} }] });
    const { factId } = (refusal.answer as { items: { factId: string }[] }).items[0]!;
    const winner = { ...vertex, key: { id: 'first' } };
    const first = submission.submit({ vertices: [{ ...winner, factId }] });
    await entered.promise;
    const second = submission.submit({ vertices: [{ ...vertex, key: { id: 'second' }, factId }] });
    proceed.resolve();
    const [accepted, rejected] = await Promise.all([first, second]);
    expect(accepted.answer).toMatchObject({ items: [{ factId, status: 'accepted' }] });
    expect(rejected.answer).toMatchObject({ items: [{ code: 'CONFLICT', status: 'rejected' }] });
    expect(written).toEqual([{ vertices: [winner] }]);
    expect(submission.read().vertices).toEqual([winner]);
  });

  test('a corrected key at a different batch index closes the original rejection', async () => {
    const { submission } = setup();
    const first = { vertices: [vertex, { ...vertex, key: {} }] };
    const rejection = (await submission.submit(first)).answer as { items: { factId: string }[] };
    const { factId } = rejection.items[1]!;
    expect(submission.read().dropped).toHaveLength(1);
    const corrected = await submission.submit({ vertices: [{ ...vertex, factId, key: { id: 'b' } }] });
    expect(corrected.answer).toMatchObject({ items: [{ index: 0, factId, status: 'accepted' }] });
    expect((await submission.submit(first)).answer).toMatchObject({ items: [{}, { index: 1, factId, status: 'rejected' }] });
    expect(submission.read().dropped).toHaveLength(0);
  });

  test('a wholly rejected request reaches the receipt writer without application facts', async () => {
    const checkpoint = () => { throw new Error('a rejection advanced the fact checkpoint'); };
    const requests: unknown[] = [];
    const { submission } = setup({
      durableBatches: true,
      onFactBatchCommitted: checkpoint,
      commit: async (operation, rejection) => {
        expect(operation).toEqual({});
        expect(rejection?.rejected).toEqual([expect.objectContaining({ where: 'vertices[0]' })]);
        requests.push(rejection?.input);
        if (requests.length === 2) return { receipt: 'rejected-1', written: 0, duplicate: true, rejected: rejection?.rejected };
        return { receipt: requests.length === 1 ? 'rejected-1' : 'rejected-2', written: 0, duplicate: false };
      },
    });
    const first = { vertices: [{ ...vertex, key: {} }] };
    const other = { vertices: [{ ...vertex, key: { wrong: 'other' } }] };
    expect((await submission.submit(first)).answer).toMatchObject({ receipt: 'rejected-1', committed: 0, dropped: [expect.any(String)] });
    expect((await submission.submit(first)).answer).toMatchObject({ receipt: 'rejected-1', committed: 0, duplicate: true });
    expect((await submission.submit(other)).answer).toMatchObject({ receipt: 'rejected-2', committed: 0 });
    expect(requests).toEqual([first, first, other]);
    expect(submission.read().vertices).toEqual([]);
    expect(submission.read().dropped).toHaveLength(2);
  });

  test('an unavailable evidence store does not become a saved row refusal', async () => {
    const { submission, committed } = setup({
      durableBatches: true,
      readValue: async () => { throw new Error('database unavailable'); },
    });
    await expect(submission.submit({ vertices: [vertex] })).rejects.toThrow('database unavailable');
    expect(committed).toEqual([]);
    expect(submission.read().dropped).toEqual([]);
  });

  test('ordered receipts restore each fact separately and replay the original mixed response', async () => {
    type Batch = NonNullable<Parameters<AgentSubmissionHost['commit']>[1]>;
    const stored = new Map<string, { request: { submission: unknown }; answer: {
      receipt: string; written: number; confirmationOrder: number; items: Batch['items']; rejected: Batch['rejected'];
    } }>();
    const writes: PluginFactsOperation[] = [];
    const { host, submission } = setup({
      durableBatches: true,
      loadReceipts: async () => [...stored.values()].reverse(),
      commit: async (operation, batch) => {
        const key = JSON.stringify(batch!.input);
        const previous = stored.get(key);
        if (previous !== undefined) return { ...previous.answer, duplicate: true };
        const written = operation.vertices?.length ?? 0;
        if (written > 0) writes.push(operation);
        const answer = { receipt: key, written, confirmationOrder: stored.size + 1, items: batch!.items, rejected: batch!.rejected };
        stored.set(key, { request: { submission: batch!.input }, answer });
        return { ...answer, duplicate: false };
      },
    });
    const badFirst = { vertices: [{ ...vertex, key: { bad: 1 } }] };
    const badSecond = { vertices: [vertex, { ...vertex, key: {} }] };
    const id = (answer: unknown, index: number) => (answer as { items: { factId: string }[] }).items[index]!.factId;
    const firstId = id((await submission.submit(badFirst)).answer, 0);
    const secondId = id((await submission.submit(badSecond)).answer, 1);
    const restarted = createAgentSubmission(host);
    expect((await restarted.submit({ vertices: [{ ...vertex, factId: secondId, key: { id: 'b' } }] })).answer)
      .toMatchObject({ items: [{ factId: secondId, status: 'accepted' }] });
    expect(await restarted.unfinished()).toMatchObject([{ factId: firstId }]);
    expect((await restarted.submit({ vertices: [{ ...vertex, factId: firstId, key: { id: 'c' } }] })).answer)
      .toMatchObject({ items: [{ factId: firstId, status: 'accepted' }] });
    const recovered = createAgentSubmission(host);
    expect(await recovered.unfinished()).toEqual([]);
    expect((await recovered.submit(badSecond)).answer).toMatchObject({
      duplicate: true, items: [{ status: 'accepted' }, { factId: secondId, status: 'rejected' }],
    });
    expect((await recovered.submit(badFirst)).answer).toMatchObject({ duplicate: true, items: [{ factId: firstId, status: 'rejected' }] });
    expect(recovered.read().dropped).toEqual([]);
    expect(stored.size).toBe(4);
    expect(writes).toHaveLength(3);
    const conflict = await recovered.submit({ vertices: [
      { ...vertex, factId: secondId, key: { id: 'b' }, values: { title: 'Replacement' } },
      { ...vertex, key: { id: 'd' } },
    ] });
    expect(conflict.answer).toMatchObject({ items: [{ status: 'rejected', code: 'CONFLICT' }, { status: 'accepted' }] });
    expect(writes.at(-1)?.vertices).toEqual([{ ...vertex, key: { id: 'd' } }]);
    expect(recovered.read().vertices.find(row => row.key.id === 'b')?.values).toEqual(vertex.values);
  });

  test('restoring a complete generation recalls applied retractions', async () => {
    const { submission } = setup({ loadReceipts: async () => [
      { request: { submission: { end: { state: 'complete' } } },
        answer: { confirmationOrder: 2, items: [], end: { state: 'complete' } } },
      { request: { submission: { removals: [removal] } },
        answer: { confirmationOrder: 1, items: [{ factId: 'removed', list: 'removals', index: 0, status: 'held' }] } },
    ] });
    expect(await submission.unfinished()).toEqual([]);
    expect(submission.read()).toMatchObject({ end: { state: 'complete' }, removals: [removal] });
  });

  test('an existing vertex keeps its required relation and its fact ID', async () => {
    const relation = { ...edgeRemoval, evidence: vertex.evidence };
    const writes: PluginFactsOperation[] = [];
    const { submission } = setup({
      durableBatches: true,
      validateRow: ({ vertices }) => vertices?.length ? 'existing-uid' : undefined,
      async commit(operation, batch) {
        writes.push(operation);
        return { receipt: String(writes.length), written: operation.edges?.length ?? 0, duplicate: false, items: batch!.items };
      },
    });
    const first = await submission.submit({ vertices: [vertex] }, [[relation]]);
    const { factId } = (first.answer as { items: { factId: string }[] }).items[0]!;
    expect(first.answer).toMatchObject({ committed: 1, items: [{ factId, status: 'duplicate', uid: 'existing-uid' }] });
    expect(writes[0]).toEqual({ edges: [relation] });
    expect(submission.read()).toMatchObject({ vertices: [vertex], edges: [relation] });
    const next = await submission.submit({ vertices: [vertex], problems: [{ path: 'docs/b.md', line: 1, message: 'unreadable' }] }, [[relation]]);
    expect(next.answer).toMatchObject({ committed: 0, items: [{ factId, status: 'duplicate' }, {}] });
  });

  test('an explicit empty completion has its own durable receipt and can be replayed', async () => {
    type Batch = NonNullable<Parameters<AgentSubmissionHost['commit']>[1]>;
    let standing: Batch | undefined;
    const { submission } = setup({
      durableBatches: true,
      commit: async (operation, batch) => {
        expect(operation).toEqual({});
        expect(batch!.input).toEqual({ end: { state: 'complete' } });
        const duplicate = standing !== undefined;
        expect(batch!.replayOnly === true).toBe(duplicate);
        standing ??= batch;
        return { receipt: 'empty', written: 0, duplicate, items: [], end: standing!.end };
      },
    });
    expect(submission.read().end).toBeUndefined();
    const request = { end: { state: 'complete' } };
    expect((await submission.submit(request)).answer).toMatchObject({ end: 'complete', receipt: 'empty', committed: 0 });
    expect((await submission.submit(request)).answer).toMatchObject({ end: 'complete', receipt: 'empty', duplicate: true });
  });

  test('a crash after the commit but before the ack leaves a receipt the retry finds', async () => {
    const { host, committed } = setup();
    // The attempt commits and then dies before its answer is written: what it wrote still stands in the graph.
    const died = createAgentSubmission({
      ...host,
      onFactBatchCommitted: () => { throw new Error('the process died before the answer was written'); },
    });
    await expect(died.submit({ vertices: [vertex] })).rejects.toThrow('the process died');
    expect(committed).toHaveLength(1);
    // The restarted turn resubmits the same batch and is answered by the receipt, without a second write.
    const restarted = createAgentSubmission(host);
    const answer = await restarted.submit({ vertices: [vertex] });
    expect(answer.isError).toBe(false);
    expect(answer.answer).toMatchObject({ duplicate: true, receipt: 'receipt-0' });
    expect(committed).toHaveLength(1);
  });

  test('the writer\'s own refusal is the tool\'s failure, and the call remembers nothing of it', async () => {
    let calls = 0;
    const { submission } = setup({
      commit: async () => { calls += 1; throw new SubmissionRefused('src/fill/plugin-turns.ts:1: operation writes outside selected paths'); },
    });
    const answer = await submission.submit({ vertices: [vertex] });
    expect(answer.isError).toBe(true);
    expect(answer.answer).toMatchObject({ error: { code: 'not-committed' } });
    expect(JSON.stringify(answer.answer)).toContain('outside selected paths');
    expect(submission.read().vertices).toEqual([]);
    expect(calls).toBe(1);
  });

  test('a refused write can be retried without losing its entries', async () => {
    let calls = 0;
    const { submission } = setup({ commit: async () => {
      calls += 1;
      if (calls === 1) throw new SubmissionRefused('try again');
      return { receipt: 'ok', written: 1, duplicate: false };
    } });
    expect((await submission.submit({ vertices: [vertex] })).isError).toBe(true);
    expect((await submission.submit({ vertices: [vertex] })).answer).toMatchObject({ receipt: 'ok' });
    expect(calls).toBe(2);
  });

  test("ALX-3124: the graph writer's own refusal answers the tool, and the turn can still state its end", async () => {
    // The stand's run died here: a term without its subject field raised `REQUIRED_PARENT doc.term.doc.term-subject`,
    // which killed the whole turn and left the unit "no unit published". The writer's words are the agent's to read.
    const { submission } = setup({
      commit: async () => { throw new Error('src/graph/write.ts:61: REQUIRED_PARENT doc.term.doc.term-subject'); },
    });
    const refusedBatch = await submission.submit({ vertices: [vertex] });
    expect(refusedBatch.isError).toBe(true);
    expect(refusedBatch.answer).toMatchObject({ error: { code: 'not-committed' } });
    expect(JSON.stringify(refusedBatch.answer)).toContain('REQUIRED_PARENT doc.term.doc.term-subject');
    expect(submission.read().vertices).toEqual([]);
    // The turn is alive: a partial end still states why the kind was left unfilled.
    const ended = await submission.submit({ end: { state: 'partial', cause: 'no subject field holds the term' } });
    expect(ended.isError).toBe(false);
    expect(submission.read().end).toEqual({ state: 'partial', cause: 'no subject field holds the term' });
  });

  test('a lost lease propagates instead of being answered', async () => {
    const stale = new Error('the attempt lost its fence');
    const { submission } = setup({ commit: async () => { throw stale; } });
    await expect(submission.submit({ vertices: [vertex] })).rejects.toBe(stale);
  });

  test('a cut authority takes no new work at all', async () => {
    let calls = 0;
    const { submission } = setup({ isToolAuthorityRevoked: () => true, commit: async () => { calls += 1; return { receipt: 'never', written: 0, duplicate: false }; } });
    const answer = await submission.submit({ vertices: [vertex] });
    expect(answer.isError).toBe(true);
    expect(answer.answer).toMatchObject({ error: { code: 'revoked' } });
    expect(calls).toBe(0);
    expect(submission.read().vertices).toEqual([]);
  });
});

describe('submit_result leaves an entry it cannot take out, and names it', () => {
  test('an undeclared kind is left out while the entries beside it stand', async () => {
    const { submission, committed } = setup();
    const answer = await submission.submit({ vertices: [{ ...vertex, kind: 'other' }, vertex], end: { state: 'complete' } });
    expect(answer.isError).toBe(false);
    expect(committed[0]!.vertices).toEqual([vertex as never]);
    // A complete marker over entries that could not be taken is answered as a partial with their places named: the
    // agent is never told its whole answer stands when the contract cut it.
    expect(submission.read().end).toMatchObject({ state: 'partial' });
    expect(String((submission.read().end as { cause?: string }).cause)).toContain('vertices[0]');
    expect(String((submission.read().end as { cause?: string }).cause)).toContain('declares no vertex kind');
  });

  const { lineStart: _lineStart, ...noStart } = vertex.evidence;
  const { lineEnd: _lineEnd, ...noEnd } = vertex.evidence;
  const { evidence: _evidence, ...withoutEvidence } = vertex;
  test.each([
    ['no evidence', undefined, 'evidenceBase'],
    ['no lineStart', noStart, 'lineStart'],
    ['no lineEnd', noEnd, 'lineEnd'],
    ['mutable code.file', { ...vertex.evidence, target: { kind: 'code.file', key: { path: 'docs/a.md' } } }, 'evidenceBase'],
    ['lineEnd past the file', { ...vertex.evidence, lineEnd: 3 }, 'outside the graph file'],
    ['missing digest', { ...vertex.evidence, target: { ...evidenceTarget, key: { digest: 'missing' } } }, 'evidenceBase'],
  ])('%s is left out with its place', async (_case, evidence, reason) => {
    const { submission, committed } = setup({ evidenceContracts: [...evidenceContracts, { name: 'code.file', evidence: undefined }] });
    const answer = await submission.submit({ vertices: [{ ...withoutEvidence, ...(evidence === undefined ? {} : { evidence }) }] });
    expect(answer.isError).toBe(false);
    expect(committed).toHaveLength(0);
    expect(JSON.stringify(answer.answer)).toContain('vertices[0]');
    expect(JSON.stringify(answer.answer)).toContain(reason);
  });

  test('facts across batches share immutable content reads by their full target identity', async () => {
    const seen: unknown[] = [];
    const keyEdges = { repository: { kind: 'repository', key: { name: 'a' } } };
    const otherKeyEdges = { repository: { kind: 'repository', key: { name: 'b' } } };
    const { submission, committed } = setup({ readValue: async (kind, key, field, parents) => {
      seen.push({ kind, key, field, parents });
      return content;
    } });
    const fact = (id: string, parents: typeof keyEdges) => ({ ...vertex, key: { id }, evidence: { ...vertex.evidence, target: { ...evidenceTarget, keyEdges: parents } } });
    await submission.submit({ vertices: [fact('1', keyEdges), fact('2', keyEdges)] });
    await submission.submit({ vertices: [fact('3', keyEdges), fact('4', otherKeyEdges)] });
    expect(committed.map((operation) => operation.vertices?.length)).toEqual([2, 2]);
    expect(seen).toEqual([keyEdges, otherKeyEdges].map((parents) => ({ ...evidenceTarget, field: 'content', parents })));
  });

  test('a duplicate of an earlier batch is named, and the first entry stands', async () => {
    const { submission, committed } = setup();
    await submission.submit({ vertices: [vertex] });
    const second = await submission.submit({ vertices: [{ ...vertex, values: { title: 'B' } }] });
    expect(committed).toHaveLength(1);
    expect(JSON.stringify(second.answer)).toContain('duplicate of vertices[0]');
  });

  test('a bare uid as the evidence target is refused with the evidenceBase shape to copy (ALX-3803)', async () => {
    const { submission, committed } = setup();
    const bare = { ...vertex, evidence: { ...vertex.evidence, target: { uid: '00000000-0000-4000-8000-000000000000' } } };
    const answer = await submission.putBatch('vertices', [bare]) as { error?: { code: string; fixHint: string; items: { status: string; path?: string; reason?: string }[] } };
    expect(committed).toHaveLength(0);
    expect(answer.error?.code).toBe('INVALID_ARGUMENT');
    expect(answer.error?.fixHint).toContain('evidenceBase');
    expect(answer.error?.items[0]).toMatchObject({ status: 'rejected', path: '/entities/0/evidence' });
    expect(answer.error?.items[0]?.reason).toContain('evidenceBase');
    expect(answer.error?.items[0]?.reason).toContain('evidence.target accepts kind, key and optional keyEdges');
  });

  test('a row without a usable citation names the evidenceBase it must copy', async () => {
    const { submission, committed } = setup();
    const { evidence: _evidence, ...uncited } = vertex;
    const answer = await submission.putBatch('vertices', [uncited]) as { error?: { fixHint: string; items: { reason?: string }[] } };
    expect(committed).toHaveLength(0);
    expect(answer.error?.fixHint).toContain('evidenceBase');
    expect(answer.error?.items[0]?.reason).toContain('evidenceBase');
  });
});

describe('the final marker is the only proof of coverage', () => {
  test('a batch without a marker leaves the end unstated, and nothing becomes an empty success', async () => {
    const { submission } = setup();
    await submission.submit({ vertices: [vertex] });
    expect(submission.read().end).toBeUndefined();
    expect(submission.read().vertices).toHaveLength(1);
  });

  test('a marker is stated once, and no batch follows it', async () => {
    const { submission } = setup();
    await submission.submit({ vertices: [vertex] });
    await submission.submit({ end: { state: 'complete' } });
    const second = await submission.submit({ end: { state: 'complete' } });
    expect(second.isError).toBe(true);
    expect(JSON.stringify(second.answer)).toContain('already ended');
    const third = await submission.submit({ vertices: [vertex] });
    expect(third.isError).toBe(true);
  });

  test('a partial end keeps what was committed and states its cause', async () => {
    const { submission, committed } = setup();
    await submission.submit({ vertices: [vertex] });
    const answer = await submission.submit({ end: { state: 'partial', cause: 'the second file could not be read' } });
    expect(answer.isError).toBe(false);
    expect(committed).toHaveLength(1);
    expect(submission.read()).toMatchObject({ end: { state: 'partial', cause: 'the second file could not be read' } });
    expect(submission.read().vertices).toHaveLength(1);
  });

  test('inapplicable needs a complete search: no instance, no unread place and nothing left out', async () => {
    const { submission } = setup();
    const withFacts = await submission.submit({ vertices: [vertex], end: { state: 'inapplicable', searched: 'the repository', evidence: [{ target: evidenceTarget, path: 'docs/a.md' }] } });
    expect(withFacts.isError).toBe(true);
    const bare = setup();
    const withPlace = await bare.submission.submit({ problems: [{ path: 'docs/a.md', line: 1, message: 'unreadable' }], end: { state: 'inapplicable', searched: 'the repository', evidence: [{ target: evidenceTarget, path: 'docs/a.md' }] } });
    expect(withPlace.isError).toBe(true);
    const clean = setup();
    const answered = await clean.submission.submit({ end: { state: 'inapplicable', searched: 'the repository', evidence: [{ target: evidenceTarget, path: 'docs/a.md' }] } });
    expect(answered.isError).toBe(false);
    expect(clean.submission.read().end).toMatchObject({ state: 'inapplicable' });
  });

  test('a complete marker with rejected entries does not commit retractions', async () => {
    const { submission, committed } = setup();
    await submission.submit({ removals: [{ kind: 'summary', key: { id: 'a' } }] });
    const result = await submission.submit({ vertices: [{ ...vertex, kind: 'other' }], end: { state: 'complete' } });
    expect(result.answer).toMatchObject({ end: 'partial', retractionsDropped: 1 });
    expect(submission.read().end).toEqual({ state: 'partial', cause: expect.stringMatching(/^1 entry was left out: vertices\[0\]/u) });
    expect(committed).toHaveLength(0);
  });

  test('invalid vertex and edge retractions are reported before a final marker', async () => {
    const { submission, committed } = setup();
    const first = await submission.submit({
      removals: [{ kind: 'summary', key: { wrong: 'c' } }, removal],
      edgeRemovals: [{ ...edgeRemoval, kind: 'other' }, edgeRemoval],
    });
    expect(first.answer).toMatchObject({
      retractionsHeld: 2,
      dropped: [expect.stringContaining('removals[0]'), expect.stringContaining('edgeRemovals[0]')],
    });
    expect(committed).toHaveLength(0);
    const end = await submission.submit({ end: { state: 'complete' } });
    expect(end.answer).toMatchObject({ end: 'partial', retractionsDropped: 2 });
    expect(committed).toHaveLength(0);
  });

  test('replaying the same or overlapping retractions holds each identity once', async () => {
    const { submission, committed } = setup();
    const batch = { removals: [removal], edgeRemovals: [edgeRemoval] };
    expect((await submission.submit(batch)).answer).toMatchObject({ duplicate: false, retractionsHeld: 2 });
    expect((await submission.submit(batch)).answer).toMatchObject({ duplicate: true, retractionsHeld: 2 });
    expect((await submission.submit({ removals: [removal] })).answer).toMatchObject({ retractionsHeld: 2 });
    expect((await submission.submit({ end: { state: 'complete' } })).answer).toMatchObject({ end: 'complete', committed: 2 });
    expect(committed).toEqual([batch]);
  });

  test('corrected vertex and edge entries allow a complete end and commit the held retraction', async () => {
    const { submission, committed } = setup();
    const old = { ...removal, key: { id: 'old' } };
    const edge = { ...edgeRemoval, evidence: vertex.evidence };
    const first = await submission.submit({
      removals: [old],
      vertices: [{ ...vertex, evidence: { ...vertex.evidence, lineStart: 0 } }],
      edges: [edgeRemoval],
    });
    expect(first.answer).toMatchObject({ dropped: [expect.stringContaining('vertices[0]'), expect.stringContaining('edges[0]')] });
    const { items } = first.answer as { items: { factId: string }[] };
    const end = await submission.submit({
      vertices: [{ ...vertex, factId: items[0]!.factId }],
      edges: [{ ...edge, factId: items[1]!.factId }],
      end: { state: 'complete' },
    });
    expect(end.answer).toMatchObject({ end: 'complete' });
    expect(committed).toEqual([{ vertices: [vertex], edges: [edge] }, { removals: [old] }]);
    expect(submission.read().dropped).toEqual([]);
  });

  test('a retraction is held until a complete end, and dropped by a partial one', async () => {
    const held = setup();
    const waiting = await held.submission.submit({ removals: [{ kind: 'summary', key: { id: 'a' } }] });
    expect(waiting.answer).toMatchObject({ retractionsHeld: 1 });
    expect(held.committed).toHaveLength(0);
    await held.submission.submit({ end: { state: 'complete' } });
    expect(held.committed).toHaveLength(1);
    expect(held.committed[0]!.removals).toHaveLength(1);
    expect(held.submission.read().removals).toHaveLength(1);

    const partial = setup();
    await partial.submission.submit({ removals: [{ kind: 'summary', key: { id: 'a' } }] });
    const dropped = await partial.submission.submit({ end: { state: 'partial', cause: 'one file could not be read' } });
    expect(dropped.answer).toMatchObject({ retractionsDropped: 1 });
    expect(partial.committed).toHaveLength(0);
    expect(partial.submission.read().removals).toEqual([]);
  });
});

describe('the submission holds the bound of one message and nothing smaller', () => {
  test('the bound of one call is the plugin protocol\'s own message bound, and no smaller number of its own', () => {
    // One number is the bound both sides count against (#423): the SDK packs against it, the host reads against it, and
    // a submission is measured against it. A third, smaller limit here would cut a batch the protocol would have carried.
    expect(SUBMISSION_MESSAGE_BYTES).toBe(PLUGIN_MESSAGE_BYTES);
    expect(SUBMISSION_MESSAGE_BYTES).toBe(DEFAULT_HOST_LIMITS.maxMessageBytes);
  });

  test('a call past the message bound is refused by its own byte count, before anything is written', async () => {
    const { submission, committed } = setup();
    const big = { vertices: [{ ...vertex, values: { title: 'x'.repeat(SUBMISSION_MESSAGE_BYTES) } }] };
    const answer = await submission.submit(big);
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer.answer)).toContain(String(SUBMISSION_MESSAGE_BYTES));
    expect(committed).toHaveLength(0);
  });

  test('a malformed list is a refused call, never an empty complete one', async () => {
    const { submission, committed } = setup();
    const answer = await submission.submit({ vertices: 'malformed' });
    expect(answer.isError).toBe(true);
    expect(JSON.stringify(answer.answer)).toContain('vertices');
    expect(committed).toHaveLength(0);
  });
});

describe('task-oriented finalization', () => {
  test('replays the same final receipt and refuses a different final marker', async () => {
    const { submission, committed } = setup();
    expect(await submission.retract([removal], [])).toMatchObject({ items: [{ status: 'held' }] });
    expect(committed).toHaveLength(0);
    const first = await submission.finish({ status: 'complete' });
    expect(first).toMatchObject({ requestedStatus: 'complete', effectiveStatus: 'complete', retractions: { applied: 1, dropped: 0 }, receipt: 'receipt-0' });
    expect(await submission.finish({ status: 'complete' })).toEqual(first);
    expect(await submission.finish({ status: 'partial', cause: 'input unread' })).toMatchObject({ error: { code: 'UNIT_FINALIZED' } });
    expect(committed).toHaveLength(1);
  });

  test('an unread place makes complete partial and discards held retractions', async () => {
    const { submission, committed } = setup();
    await submission.submit({ removals: [removal] });
    await submission.submit({ problems: [{ path: 'docs/a.md', line: 1, message: 'unreadable' }] });
    const answer = await submission.finish({ status: 'complete' });
    expect(answer).toMatchObject({ requestedStatus: 'complete', effectiveStatus: 'partial', retractions: { applied: 0, dropped: 1 } });
    expect(committed).toHaveLength(0);
    expect(submission.read().end).toMatchObject({ state: 'partial' });
  });

  test('a stopped attempt cannot apply a held retraction', async () => {
    let stopped = false;
    const { submission, committed } = setup({ isToolAuthorityRevoked: () => stopped });
    expect(await submission.retract([removal], [])).toMatchObject({ items: [{ status: 'held' }] });
    stopped = true;
    expect(await submission.finish({ status: 'complete' })).toMatchObject({ error: { code: 'TURN_CUT' } });
    expect(submission.read().end).toBeUndefined();
    expect(committed).toHaveLength(0);
  });

  test('a concurrent finish cannot overtake a pending batch', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { submission } = setup({ commit: async () => {
      entered.resolve();
      await release.promise;
      return { receipt: 'receipt-0', written: 1, duplicate: false };
    } });
    const batch = submission.putBatch('vertices', [vertex]);
    await entered.promise;
    const finished = submission.finish({ status: 'complete' });
    expect(submission.read().end).toBeUndefined();
    release.resolve();
    expect(await batch).toMatchObject({ items: [{ status: 'accepted' }] });
    expect(await finished).toMatchObject({ effectiveStatus: 'complete', acceptedCount: 1 });
  });

  test('inapplicable requires a valid line citation and permits correction', async () => {
    const { submission } = setup();
    const request = { status: 'inapplicable' as const, searched: 'the repository' };
    const citation = { target: evidenceTarget, path: 'docs/a.md', lineStart: 1, lineEnd: 1 };
    expect(await submission.finish({ ...request, evidence: [{ ...citation, lineEnd: 999 }] }))
      .toMatchObject({ error: { code: 'EVIDENCE_INVALID', path: '/evidence/0' } });
    expect(await submission.finish({ ...request, evidence: [{ ...citation, lineStart: 2 }] }))
      .toMatchObject({ error: { code: 'EVIDENCE_INVALID', path: '/evidence/0' } });
    expect(submission.read().end).toBeUndefined();
    expect(await submission.finish({ ...request, evidence: [citation] }))
      .toMatchObject({ requestedStatus: 'inapplicable', effectiveStatus: 'inapplicable' });
  });
});

describe('task-oriented batch receipts', () => {
  test('names every row, then admits a correction and recognizes its replay', async () => {
    const { submission, committed } = setup();
    const valid = { ...vertex, key: { id: 'b' } };
    const wrong = { ...vertex, evidence: { ...vertex.evidence, lineEnd: 999 } };
    const first = await submission.putBatch('vertices', [wrong, valid]);
    expect(first).toMatchObject({ receipt: 'receipt-0', items: [
      { index: 0, status: 'rejected', code: 'EVIDENCE_INVALID', path: '/entities/0' },
      { index: 1, status: 'accepted' },
    ] });
    expect(await submission.putBatch('vertices', [vertex])).toMatchObject({ items: [{ index: 0, status: 'accepted' }] });
    expect(await submission.putBatch('vertices', [vertex])).toMatchObject({ items: [{ index: 0, status: 'duplicate' }] });
    expect(await submission.finish({ status: 'complete' })).toMatchObject({ effectiveStatus: 'complete', rejectedCount: 0 });
    expect(committed).toHaveLength(2);
  });

  test('an accepted row states the canonical uid the writer named, a replay restates it and a rejected row never does', async () => {
    // The writer names the uids inside its own transaction, vertices before edges (ALX-3329): the receipt reads them back
    // in the order the rows were kept, so a later command names the same subject without a second read.
    const { submission } = setup({ commit: async operation => ({
      receipt: 'receipt-0', written: (operation.vertices?.length ?? 0) + (operation.edges?.length ?? 0), duplicate: false,
      uids: [...(operation.vertices ?? []).map((_one, index) => `vertex-uid-${String(index)}`),
        ...(operation.edges ?? []).map((_one, index) => `edge-uid-${String(index)}`)],
    }) });
    const valid = { ...vertex, key: { id: 'b' } };
    const wrong = { ...vertex, evidence: { ...vertex.evidence, lineEnd: 999 } };
    const first = await submission.putBatch('vertices', [wrong, valid]);
    // The rejected row states no uid: it names no identity the graph holds, and the writer never named it.
    expect(first).toMatchObject({ items: [
      { index: 0, status: 'rejected' },
      { index: 1, status: 'accepted', uid: 'vertex-uid-0' },
    ] });
    expect((first as { items: readonly { uid?: string }[] }).items[0]?.uid).toBeUndefined();
    expect(await submission.putBatch('vertices', [valid])).toMatchObject({ items: [{ status: 'duplicate', uid: 'vertex-uid-0' }] });
    const relation = { ...edgeRemoval, evidence: vertex.evidence };
    expect(await submission.putBatch('edges', [relation])).toMatchObject({ items: [{ status: 'accepted', uid: 'edge-uid-0' }] });
    expect(await submission.putBatch('edges', [relation])).toMatchObject({ items: [{ status: 'duplicate', uid: 'edge-uid-0' }] });
  });

  test('a failed atomic writer produces no accepted status and hides its internal message', async () => {
    const { submission } = setup({ commit: async () => { throw new SubmissionRefused('/private/store/writer.ts:16: write refused'); } });
    const answer = await submission.putBatch('vertices', [vertex]);
    expect(answer).toMatchObject({ error: { code: 'NOT_COMMITTED', items: [
      { index: 0, status: 'rejected', code: 'NOT_COMMITTED' },
    ] } });
    expect(JSON.stringify(answer)).not.toContain('/private/store');
    expect(submission.read().vertices).toHaveLength(0);
  });

  test('a recognized graph refusal keeps its reason without the writer location', async () => {
    const { submission } = setup({ commit: async () => {
      throw new Error('/private/store/writer.ts:16: REQUIRED_PARENT Supply the owning repository.');
    } });
    const answer = await submission.putBatch('vertices', [vertex]);
    expect(answer).toMatchObject({ error: { code: 'NOT_COMMITTED', items: [
      { status: 'rejected', reason: 'REQUIRED_PARENT Supply the owning repository.' },
    ] } });
    expect(JSON.stringify(answer)).not.toContain('/private/store');
  });
});

test('resolved problems deduplicate and participate in final coverage', async () => {
  const { submission } = setup();
  const location = { path: 'docs/a.md', line: 1 };
  expect(await submission.reportProblem({ ...location, message: ' ' })).toMatchObject({ error: { code: 'INVALID_ARGUMENT' } });
  expect(await submission.reportProblem({ ...location, message: ' unreadable ' })).toEqual({ status: 'accepted' });
  expect(await submission.reportProblem({ ...location, message: 'unreadable' })).toEqual({ status: 'duplicate' });
  expect(submission.read().problems).toHaveLength(1);
  expect(await submission.finish({ status: 'complete' })).toMatchObject({ effectiveStatus: 'partial' });
  expect(await submission.reportProblem({ ...location, message: 'another problem' })).toMatchObject({ error: { code: 'UNIT_FINALIZED' } });
});

test('a row with required relations is atomic, rejects an invalid relation, and replays its original receipt', async () => {
  const { submission, committed } = setup();
  const relation = { ...edgeRemoval, evidence: vertex.evidence };
  const row = { vertex, requiredRelations: [relation] };
  const malformed = { vertex: { ...vertex, key: { id: 'c' } }, requiredRelations: [null] };
  const result = await submission.putEntities([malformed, row]);
  expect(result).toMatchObject({ receipt: 'receipt-0', items: [
    { index: 0, status: 'rejected', path: '/entities/0/requiredRelations/0' },
    { index: 1, status: 'accepted' },
  ] });
  expect(committed).toEqual([{ vertices: [vertex], edges: [relation] }]);
  expect(await submission.putEntities([row])).toMatchObject({ items: [{ status: 'duplicate' }] });
  expect(await submission.putEntities([{ ...row, requiredRelations: [{ ...relation, to: { kind: 'summary', key: { id: 'd' } } }] }]))
    .toMatchObject({ error: { items: [{ status: 'rejected', code: 'CONFLICT' }] } });
  expect(committed).toHaveLength(1);
});

test('a rolled-back fact remains an omission until corrected and cannot authorize a held retraction', async () => {
  const reports: PluginFactsOperation[] = [];
  let writable = false;
  const failed = () => setup({ commit: async operation => {
    reports.push(operation);
    if (!writable) throw new SubmissionRefused('writer refused the batch');
    return { receipt: 'corrected', written: 1, duplicate: false };
  } });
  const { submission } = failed();
  await submission.retract([removal], []);
  expect(await submission.putEntities([{ vertex }])).toMatchObject({ error: { code: 'NOT_COMMITTED' } });
  expect(await submission.finish({ status: 'complete' })).toMatchObject({
    effectiveStatus: 'partial', retractions: { applied: 0, dropped: 1 },
  });
  expect(reports).toEqual([{ vertices: [vertex] }]);

  const retry = failed().submission;
  expect(await retry.putEntities([{ vertex }])).toMatchObject({ error: { code: 'NOT_COMMITTED' } });
  writable = true;
  expect(await retry.putEntities([{ vertex }])).toMatchObject({ items: [{ status: 'accepted' }] });
  expect(await retry.finish({ status: 'complete' })).toMatchObject({ effectiveStatus: 'complete', rejectedCount: 0 });
});
