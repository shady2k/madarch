/**
 * The typed `submit_result` tool (plan ALX-2178, PR 1, sections 3 and 4): batches of facts that are committed by the
 * one writer before their `ack` is written, an idempotent receipt per payload, one explicit final marker, and the
 * places of the entries a batch could not take.
 *
 * These cases stand at the tool, with the writer stubbed by its own answer: the write itself, the receipt in the
 * graph and the run fence are the writer's own cases (`test/agent-fill-graph-mcp.test.ts`,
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
  edges: [],
};
const evidenceContracts = [{ name: 'fixture.evidence', evidence: { immutable: true as const, digestField: 'digest', contentField: 'content', digestAlgorithm: 'sha256' as const } }];
const vertex = { kind: 'summary', key: { id: 'a' }, values: { title: 'A' }, evidence: { target: evidenceTarget, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } };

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

  test('an evidence target the graph cannot confirm is left out with its place', async () => {
    const { submission, committed } = setup();
    const answer = await submission.submit({ vertices: [{ ...vertex, key: { id: 'b' }, evidence: { target: { kind: 'fixture.evidence', key: { digest: 'missing' } }, path: 'docs/a.md', lineStart: 1, lineEnd: 1 } }] });
    expect(answer.isError).toBe(false);
    expect(committed).toHaveLength(0);
    expect(JSON.stringify(answer.answer)).toContain('vertices[0]');
    expect(JSON.stringify(answer.answer)).toContain('immutable');
  });

  test('a duplicate of an earlier batch is named, and the first entry stands', async () => {
    const { submission, committed } = setup();
    await submission.submit({ vertices: [vertex] });
    const second = await submission.submit({ vertices: [{ ...vertex, values: { title: 'B' } }] });
    expect(committed).toHaveLength(1);
    expect(JSON.stringify(second.answer)).toContain('duplicate of vertices[0]');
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
    await submission.submit({ vertices: [vertex], end: { state: 'complete' } });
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
    expect(submission.read().end).toMatchObject({ state: 'partial' });
    expect(committed).toHaveLength(0);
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
