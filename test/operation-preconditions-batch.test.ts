/**
 * A final reconcile's groups are asked their terms once (ALX-3169).
 *
 * The final variant of an operation hands the writer every group of the batch at once, and the audit found the writer
 * asking each group's terms with a read of its own: three statements per group. The groups of one batch are decided
 * independently, so one read answers all of them — and a group whose subject an earlier group wrote is still asked
 * again, exactly as asking it after that write answers it. The cases below hold both halves: the reads do not follow
 * the number of groups, and the ordering-sensitive case refuses what asking group by group refuses.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createPgBossQueue } from '../src/adapters/pg-boss-queue.js';
import { prepareQueueSchema } from '../src/adapters/schemas/queue.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { createOperationHost, initializeOperationScope, type OperationPrecondition } from '../src/graph/operation-host.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { newUid } from '../src/graph/uid.js';
import type { OuterTransaction } from '../src/history-types.js';
import { countStatements } from './sql-statements.js';
import { createTestDatabaseOwner } from './test-database.js';

async function operationFixture() {
  const owner = await createTestDatabaseOwner({ authenticated: false });
  const queue = await createPgBossQueue({ owner, supervise: false });
  const declaration = { name: 'preconditions-batch', leaseSeconds: 60, retries: 0, retryDelaySeconds: 0, retryBackoff: false };
  await prepareQueueSchema(owner, { declarations: [declaration] });
  await queue.declare(declaration);
  await queue.enqueue({ queue: declaration.name, data: {} });
  const [job] = await queue.claim({ queue: declaration.name });
  const { binding, contract } = await owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, 'fixture.preconditions'));
  const runUid = newUid(), unitUid = newUid();
  await owner.transaction('write', tx => initializeOperationScope(tx, contract, binding, runUid, unitUid));
  const tally = countStatements(owner);
  const host = createOperationHost({ owner, queue, job: job!, contract, capability: binding, runUid, unitUid });
  /** The statements the work below sent, counted inside the callback's own transaction. */
  const measured = async (work: () => Promise<void>): Promise<number> => {
    tally.reset();
    await work();
    return tally.statements;
  };
  /**
   * The revision a stated-uid precondition names: the last sequence any source recorded on the subject, read the way the
   * host reads it (a subject's whole stream, both sorts).
   */
  const revisionOf = async (uid: string): Promise<string> => {
    const [row] = (await owner.run(tx => tx.query<{ seq: string }>(`SELECT coalesce(max(a.recorded_sequence),0)::text AS seq FROM assertion a JOIN (
      SELECT s.assertion_id FROM assertion_vertex_subject s JOIN edge attachment ON attachment.id=s.subject_edge_id JOIN node n ON n.id=attachment.to_node WHERE n.uid=$1::uuid
      UNION ALL
      SELECT s.assertion_id FROM assertion_edge_subject s JOIN edge e ON e.id=s.edge_id WHERE e.uid=$1::uuid
    ) subject ON subject.assertion_id=a.assertion_id`, [uid]))).rows;
    return row!.seq;
  };
  return {
    owner, queue, contract, binding, host, unitUid, tally, measured, revisionOf,
    close: async () => { await queue.stop(); await owner.close(); },
  };
}
/** Five groups whose terms name subjects the graph never stated: each is answered without a statement once the batch is read. */
function subjectGroups(count: number): readonly (readonly OperationPrecondition[])[] {
  return Array.from({ length: count }, (_, index) => [{
    subject: { sort: 'vertex' as const, kind: 'system.content-snapshot', key: { digest: `fixture-absent-${index}` } },
  }]);
}

let fixture!: Awaited<ReturnType<typeof operationFixture>>;
beforeAll(async () => { fixture = await operationFixture(); }, 120_000);
afterAll(async () => { await fixture?.close(); });

test('the terms of five groups cost the one group\'s read, and answering them costs nothing', async () => {
  {
    const single = await fixture.host.execute({ key: 'single', request: {} }, async (_tx, context) => await fixture.measured(async () => {
      await context.checkPreconditions([{ subject: { sort: 'vertex', kind: 'system.content-snapshot', key: { digest: 'fixture-absent-single' } } }]);
    }));
    let batchRead = 0, batchChecks = 0;
    const batch = await fixture.host.execute({ key: 'batch', request: {} }, async (_tx, context) => {
      const groups = subjectGroups(5);
      batchRead = await fixture.measured(async () => { await context.beginPreconditions(groups); });
      const terms = await context.beginPreconditions(groups);
      batchChecks = await fixture.measured(async () => { for (const group of groups) await terms.check(group); });
      return null;
    });
    expect(batch).toBeNull();
    // One statement for the narrowed group and two for the batch's own locked read of the named subjects.
    expect(single).toBe(3);
    expect(batchRead).toBe(3);
    // Asking the five groups after the batch read sends no statement at all: a per-group read would send fifteen.
    expect(batchChecks).toBe(0);
  }
}, 60_000);

test('an out-of-scope or missing subject is refused in the batch as it is alone', async () => {
  {
    const missing = newUid();
    const answers = await fixture.host.execute({ key: 'refusals', request: {} }, async (_tx, context) => {
      const groups: readonly (readonly OperationPrecondition[])[] = [
        [{ uid: missing, recordedSequence: '0' }],
        [{ uid: fixture.unitUid, recordedSequence: '999999999' }],
      ];
      const terms = await context.beginPreconditions(groups);
      const answer = async (group: readonly OperationPrecondition[], single: boolean): Promise<string> => {
        try {
          if (single) await context.checkPreconditions(group);
          else await terms.check(group);
        } catch (error) { return (error as Error).message.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/, '<uid>'); }
        return '';
      };
      return {
        missing: [await answer(groups[0]!, true), await answer(groups[0]!, false)],
        stale: [await answer(groups[1]!, true), await answer(groups[1]!, false)],
      };
    });
    expect(answers.missing[0]).toContain('TARGET_MISSING revision');
    expect(answers.missing[1]).toBe(answers.missing[0]!);
    expect(answers.stale[0]).toContain('REVISION_CONFLICT');
    expect(answers.stale[1]).toBe(answers.stale[0]!);
  }
}, 60_000);

test('a group whose subject an earlier group wrote is asked again, and refuses the write it can no longer see', async () => {
  {
    // What one group writes, as the terms of the next group must see it: the unit's stream moves on.
    const writeUnit = async (tx: OuterTransaction, mark: string): Promise<void> => {
      await publishGraphDrafts(tx, fixture.contract, { vertices: [
        { kind: 'system.unit', uid: fixture.unitUid, key: {}, values: { last_progress: mark }, producer: fixture.binding.sourceUid, producerVersion: '1' },
      ], removals: [] }, 1);
    };
    /** One group's terms, naming this source's stream position as it stands now. */
    const terms = async (): Promise<readonly OperationPrecondition[]> => [{ uid: fixture.unitUid, recordedSequence: await fixture.revisionOf(fixture.unitUid) }];
    // Without the claim the batch answers from the read every group shared, and the second group passes: that is the
    // read this change replaced, and the reason the claim exists.
    const sharedGroup = await terms();
    const shared = await fixture.host.execute({ key: 'shared', request: {} }, async (tx, context) => {
      const groups = [sharedGroup, sharedGroup];
      const batch = await context.beginPreconditions(groups);
      await batch.check(groups[0]!);
      await writeUnit(tx, 'revalidated-shared');
      await batch.check(groups[1]!);
      return 'shared';
    });
    expect(shared).toBe('shared');
    // With the claim the group is read again, and the write it cannot see any more is a revision conflict.
    const revalidatedGroup = await terms();
    const refusal = await fixture.host.execute({ key: 'revalidated', request: {} }, async (tx, context) => {
      const groups = [revalidatedGroup, revalidatedGroup];
      const batch = await context.beginPreconditions(groups);
      await batch.check(groups[0]!);
      await writeUnit(tx, 'revalidated-fresh');
      batch.wrote([fixture.unitUid]);
      let message = '';
      try { await batch.check(groups[1]!); } catch (error) { message = (error as Error).message; }
      return message;
    });
    expect(refusal).toContain('REVISION_CONFLICT');
  }
}, 60_000);

test('a stale first group is reported before a malformed later group', async () => {
  const stale = [{ uid: fixture.unitUid, recordedSequence: '999999999' }];
  const condition = subjectGroups(1)[0]![0]!;
  const malformed = [condition, condition];
  await expect(fixture.host.execute({ key: 'ordered-refusals', request: {} }, async (_tx, context) => {
    const terms = await context.beginPreconditions([stale, malformed]);
    await terms.check(stale);
    await terms.check(malformed);
  })).rejects.toThrow('REVISION_CONFLICT');
  await expect(fixture.host.execute({ key: 'malformed-first', request: {} }, async (_tx, context) => {
    const terms = await context.beginPreconditions([malformed, stale]);
    await terms.check(malformed);
  })).rejects.toThrow('MALFORMED_PRECONDITION');
}, 60_000);

test('subjectStreamRevisions avoids sequential scans on edge and assertion and isolates source streams', async () => {
  const target = { sort: 'vertex' as const, kind: 'system.content-snapshot', key: { digest: '341a7f98abc32e9c3faa5497047cd956631dad0b0ddbdd9b6a6762bc5b1dcf04' } };
  // Write from a second source on the same subject: own-source precondition (expected undefined) must still pass,
  // while whole-stream uid precondition must reflect the recorded sequence.
  const other = await fixture.owner.transaction('write', tx => startupBinding(tx, EMPTY_CONTRACT, 'fixture.other-source'));
  const targetUid = await fixture.owner.transaction('write', async tx => {
    await startupBinding(tx, EMPTY_CONTRACT, 'fixture.other-source', undefined, other.binding.operationUid);
    await publishGraphDrafts(tx, other.contract, {
      vertices: [{ kind: 'system.content-snapshot', key: target.key, values: { content: 'from-other-source' }, producer: other.binding.sourceUid, producerVersion: '1' }],
      removals: [],
    }, 1);
    return (await tx.query<{ uid: string }>("SELECT n.uid::text AS uid FROM node n JOIN entity e ON e.id=n.entity_id WHERE e.name='system.content-snapshot' AND n.key->>'digest'=$1", [target.key.digest])).rows[0]!.uid;
  });
  const captured: { sql: string; values: readonly unknown[] | undefined }[] = [];
  const origTx = fixture.owner.transaction.bind(fixture.owner);
  fixture.owner.transaction = async (kind, work) => await origTx(kind, async tx => {
    const origQuery = tx.query.bind(tx);
    tx.query = async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
      if (sql.includes('subject_rows AS MATERIALIZED')) captured.push({ sql, values });
      return await origQuery<Row>(sql, values);
    };
    return await work(tx);
  });
  const seq = await fixture.revisionOf(targetUid);
  expect(BigInt(seq) > 0n).toBe(true);
  try {
    await fixture.host.execute({ key: 'indexed-check', request: {} }, async (_tx, context) => {
      await context.checkPreconditions([
        { uid: targetUid, recordedSequence: seq },
        { subject: target },
      ]);
      return null;
    });
  } finally {
    fixture.owner.transaction = origTx;
  }
  expect(captured.length).toBe(2);
  // Verify PostgreSQL uses indexed plans (no Seq Scan on edge or assertion, expected Index Conds) for both queries.
  interface PlanNode { readonly "Node Type": string; readonly "Relation Name"?: string; readonly "Index Name"?: string; readonly "Index Cond"?: string; readonly Plans?: readonly PlanNode[]; }
  const walkPlan = (node: PlanNode, out: PlanNode[] = []): PlanNode[] => {
    out.push(node);
    for (const child of node.Plans ?? []) walkPlan(child, out);
    return out;
  };
  for (const query of captured) {
    const planJson = await fixture.owner.transaction('snapshot', async tx =>
      (await tx.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>('EXPLAIN (FORMAT JSON) ' + query.sql, query.values)).rows[0]!['QUERY PLAN']);
    const nodes = walkPlan(planJson[0]!.Plan);
    expect(nodes.filter(node => node['Node Type'] === 'Seq Scan' && (node['Relation Name'] === 'edge' || node['Relation Name'] === 'assertion'))).toEqual([]);
    expect(nodes.some(node => node['Relation Name'] === 'edge' && node['Index Name'] === 'edge_to' && (node['Index Cond'] ?? '').includes('to_node'))).toBe(true);
    expect(nodes.some(node => node['Relation Name'] === 'assertion' && node['Index Name'] === 'assertion_pkey' && (node['Index Cond'] ?? '').includes('assertion_id'))).toBe(true);
  }
}, 60_000);
