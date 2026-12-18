/**
 * A store binds its writer once (madarch-64o5.176, F2). The installation of a producer — the product
 * it stands in, the plugin it publishes and the rights it writes under — is discovered from the graph
 * once and remembered while the store stands, so a process's transactions bind from what it already
 * installed instead of rebuilding the rights from the graph on every one. What is remembered is still
 * checked, and a store that lost it — a start over replaced the schema — is discovered again.
 */
import { expect, test } from 'bun:test';
import { assertionValueTableName, EMPTY_CONTRACT, type GraphContract } from '../src/graph/contract.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { bootstrapWriteIdentity, writeAssertion } from '../src/graph/write.js';
import { newUid } from '../src/graph/uid.js';
import { createTestDatabaseOwner, prepareTestStore, type TestDatabaseOwner } from './test-database.js';

const contract = withAssertionContract(EMPTY_CONTRACT);
/** The installation's own lock: 739141, taken once for the discovery and not again for a remembered one. */
const INSTALLATION_LOCK = 739141;

/** The owner, with every statement the bindings make counted by what it is. */
function countedOwner(owner: TestDatabaseOwner): { readonly owner: TestDatabaseOwner; readonly discovery: () => number; readonly locks: () => number; readonly candidates: () => number; readonly reset: () => void } {
  let discovery = 0;
  let locks = 0;
  let candidates = 0;
  const counting = Object.create(owner) as TestDatabaseOwner;
  counting.transaction = async (kind, work) => await owner.transaction(kind, async tx => {
    const query = tx.query.bind(tx);
    tx.query = async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
      if (sql.includes("k.name='system.product' AND n.context_id=1")) discovery += 1;
      if (sql.includes('SELECT DISTINCT n.id,n.uid::text,n.key')) candidates += 1;
      if (values?.[0] === INSTALLATION_LOCK) locks += 1;
      return await query<Row>(sql, values);
    };
    return await work(tx);
  });
  return { owner: counting, discovery: () => discovery, locks: () => locks, candidates: () => candidates, reset: () => { discovery = 0; locks = 0; candidates = 0; } };
}

const bind = async (database: TestDatabaseOwner, declared: GraphContract = contract, producer = 'probe') =>
  await database.transaction('write', async tx => await startupBinding(tx, declared, producer));

test('repeated transactions validate the remembered installation without rediscovering the product', async () => {
  const counted = countedOwner(await createTestDatabaseOwner());
  try {
    const first = await bind(counted.owner);
    expect(counted.discovery()).toBe(1);
    expect(counted.locks()).toBe(1);
    counted.reset();
    const second = await bind(counted.owner);
    const third = await bind(counted.owner);
    // Both transactions revalidate the installation under the graph lock and reuse the remembered product.
    expect(counted.discovery()).toBe(0);
    expect(counted.locks()).toBe(0);
    expect(second.binding.productUid).toBe(first.binding.productUid);
    expect(second.binding.sourceUid).toBe(first.binding.sourceUid);
    expect(third.binding.productUid).toBe(first.binding.productUid);
    expect(second.binding.operationUid).not.toBe(first.binding.operationUid);
    expect(third.binding.operationUid).not.toBe(second.binding.operationUid);
    expect(third.contract).toEqual(first.contract);
  } finally { await counted.owner.close(); }
}, 60_000);

test('a store replaced under the process is discovered again rather than bound from what it held', async () => {
  const counted = countedOwner(await createTestDatabaseOwner());
  try {
    const before = await bind(counted.owner);
    counted.reset();
    await prepareTestStore(counted.owner, { reset: true });
    const after = await bind(counted.owner);
    expect(counted.discovery()).toBe(1);
    // The schema was replaced, so the store names another product: the identity of the one before it is gone.
    expect(after.binding.productUid).not.toBe(before.binding.productUid);
    // And what it bound writes: the new store's plugin stands, as the kind the binding names.
    const kinds = await counted.owner.run(async tx => (await tx.query<{ kind: string }>('SELECT k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=$1::uuid', [after.binding.sourceUid])).rows);
    expect(kinds.map(row => row.kind)).toEqual(['plugin']);
  } finally { await counted.owner.close(); }
}, 60_000);

test('a publication of other declarations binds its own installation under the same producer', async () => {
  const counted = countedOwner(await createTestDatabaseOwner());
  try {
    const whole = await bind(counted.owner);
    counted.reset();
    await bind(counted.owner);
    expect(counted.discovery()).toBe(0);
    // A changed catalogue is another contract revision: its writes are granted against its own declarations,
    // so it is discovered rather than bound with the rights the earlier revision was granted.
    const other = withAssertionContract({ ...EMPTY_CONTRACT, vertex: [...EMPTY_CONTRACT.vertex, { name: 'probe.kind', fields: [], identity: undefined }] } as GraphContract);
    const changed = await bind(counted.owner, other);
    expect(counted.discovery()).toBe(1);
    expect(changed.binding.contractVersion).not.toBe(whole.binding.contractVersion);
    // One producer publishes one plugin: the declarations changed, the installation did not.
    expect(changed.binding.sourceUid).toBe(whole.binding.sourceUid);
    expect(changed.binding.productUid).toBe(whole.binding.productUid);
  } finally { await counted.owner.close(); }
}, 60_000);

test('repeated startupBinding calls skip full installation reads while stamp holds, and re-read on mutation', async () => {
  const counted = countedOwner(await createTestDatabaseOwner());
  try {
    const first = await bind(counted.owner);
    expect(counted.discovery()).toBe(1);
    expect(counted.candidates()).toBe(1);
    counted.reset();
    // Repeated bindings across separate transactions (which advance recorded_sequence via startup operations)
    // must not re-run readStartupInstallations / installationCandidates.
    for (let i = 0; i < 6; i++) {
      const next = await bind(counted.owner);
      expect(next.binding.productUid).toBe(first.binding.productUid);
      expect(next.binding.sourceUid).toBe(first.binding.sourceUid);
    }
    expect(counted.discovery()).toBe(0);
    expect(counted.candidates()).toBe(0);

    // Mutate plugin metadata externally: the stamp advances, forcing a full verification and repair.
    await counted.owner.transaction('write', async tx => {
      const bound = await startupBinding(tx, contract, 'probe');
      const subject = (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [bound.binding.sourceUid])).rows[0]!;
      await writeAssertion(tx, bound.contract, {
        sort: 'vertex', kind: 'plugin', subjectId: subject.id, property: 'label', operation: 'assert', value: 'tampered',
      });
    });
    counted.reset();
    await bind(counted.owner);
    expect(counted.candidates()).toBeGreaterThanOrEqual(1);
    counted.reset();
    // After repair, subsequent calls return to zero full installation reads.
    await bind(counted.owner);
    await bind(counted.owner);
    expect(counted.candidates()).toBe(0);
  } finally { await counted.owner.close(); }
}, 60_000);

interface PlanNode {
  readonly "Node Type": string;
  readonly "Relation Name"?: string;
  readonly "Actual Rows"?: number;
  readonly "Actual Loops"?: number;
  readonly Plans?: readonly PlanNode[];
}

function collectPlanNodes(node: PlanNode, out: PlanNode[] = []): PlanNode[] {
  out.push(node);
  for (const child of node.Plans ?? []) collectPlanNodes(child, out);
  return out;
}

test('expired validTo on scope or installation invalidates the remembered binding even when $exists is unbounded', async () => {
  for (const property of ['scope', 'installation'] as const) {
    const counted = countedOwner(await createTestDatabaseOwner());
    try {
      const producer = `timed-${property}`;
      const first = await bind(counted.owner, contract, producer);
      const validTo = new Date(Date.now() + 250).toISOString();
      await counted.owner.transaction('write', async tx => {
        const bound = await startupBinding(tx, contract, producer);
        const subject = (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [bound.binding.sourceUid])).rows[0]!;
        const value = property === 'scope' ? bound.binding.productUid : JSON.stringify(['system-engine', producer]);
        // Retract the initial unbounded assertion first so only the finite-validTo assertion holds after this point.
        await writeAssertion(tx, bound.contract, {
          sort: 'vertex', kind: 'plugin', subjectId: subject.id, property, operation: 'retract',
        });
        await writeAssertion(tx, bound.contract, {
          sort: 'vertex', kind: 'plugin', subjectId: subject.id, property, operation: 'assert', value, validTo,
        });
      });
      // Refresh cache before expiry; a second call still before expiry hits the fast path.
      const beforeExpiry = await bind(counted.owner, contract, producer);
      expect(beforeExpiry.binding.sourceUid).toBe(first.binding.sourceUid);
      counted.reset();
      const fastBeforeExpiry = await bind(counted.owner, contract, producer);
      expect(fastBeforeExpiry.binding.sourceUid).toBe(first.binding.sourceUid);
      expect(counted.candidates()).toBe(0);

      // Wait past validTo: no DB write occurred, yet the fast path must miss and full lookup must not reuse the expired plugin.
      await Bun.sleep(320);
      counted.reset();
      const afterExpiry = await bind(counted.owner, contract, producer);
      expect(counted.candidates()).toBeGreaterThanOrEqual(1);
      expect(afterExpiry.binding.sourceUid).not.toBe(first.binding.sourceUid);
    } finally { await counted.owner.close(); }
  }
}, 60_000);

test('changing scope of a second already-known candidate plugin invalidates the stamp and surfaces ambiguity', async () => {
  const counted = countedOwner(await createTestDatabaseOwner());
  try {
    const first = await bind(counted.owner, contract, 'probe');
    const secondUid = newUid();
    let secondId = '';
    await counted.owner.transaction('write', async tx => {
      const bound = await startupBinding(tx, contract, 'probe');
      await bootstrapWriteIdentity(tx, 'plugin', secondUid, bound.binding.productUid);
      secondId = (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [secondUid])).rows[0]!.id;
      await writeAssertion(tx, bound.contract, { sort: 'vertex', kind: 'plugin', subjectId: secondId, property: '$exists', operation: 'assert', value: true });
      await writeAssertion(tx, bound.contract, { sort: 'vertex', kind: 'plugin', subjectId: secondId, property: 'installation', operation: 'assert', value: JSON.stringify(['system-engine', 'probe']) });
      await writeAssertion(tx, bound.contract, { sort: 'vertex', kind: 'plugin', subjectId: secondId, property: 'scope', operation: 'assert', value: newUid() });
    });
    // Refresh cache with the second candidate already known (different scope).
    const warmed = await bind(counted.owner, contract, 'probe');
    expect(warmed.binding.sourceUid).toBe(first.binding.sourceUid);
    counted.reset();
    await bind(counted.owner, contract, 'probe');
    expect(counted.candidates()).toBe(0);

    // Now change ONLY the second candidate's scope to this product (no new node, no new installation assertion).
    await counted.owner.transaction('write', async tx => {
      const bound = await startupBinding(tx, contract, 'probe');
      await writeAssertion(tx, bound.contract, { sort: 'vertex', kind: 'plugin', subjectId: secondId, property: 'scope', operation: 'assert', value: bound.binding.productUid });
    });
    counted.reset();
    await expect(bind(counted.owner, contract, 'probe')).rejects.toThrow('ambiguous installed engine plugin');
    expect(counted.candidates()).toBeGreaterThanOrEqual(1);
  } finally { await counted.owner.close(); }
}, 60_000);

test('installationStamp reads O(1) rows without Seq Scan even as historical plugin.installation rows grow', async () => {
  const owner = await createTestDatabaseOwner();
  const instTable = assertionValueTableName('plugin', 'vertex', 'installation');
  const grownTables = new Set(['node', 'edge', 'assertion', instTable]);
  try {
    await bind(owner, contract, 'probe');
    const measureStamp = async (requireIndexOnGrownTables: boolean) => {
      await owner.run(tx => tx.query('ANALYZE'));
      let captured: { sql: string; values: readonly unknown[] | undefined } | undefined;
      await owner.transaction('write', async tx => {
        const orig = tx.query.bind(tx);
        tx.query = async <Row extends object = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
          if (sql.includes('valid_window_ok')) captured = { sql, values };
          return await orig<Row>(sql, values);
        };
        await startupBinding(tx, contract, 'probe');
      });
      expect(captured).toBeDefined();
      const planRows = await owner.run(async tx => (await tx.query<{ 'QUERY PLAN': { Plan: PlanNode }[] }>('EXPLAIN (ANALYZE, FORMAT JSON) ' + captured!.sql, captured!.values)).rows[0]!['QUERY PLAN']);
      const nodes = collectPlanNodes(planRows[0]!.Plan);
      if (requireIndexOnGrownTables) {
        // Once the history tables have grown and been ANALYZEd, none of them may fall back to Seq Scan.
        const seqScans = nodes.filter(node => node['Node Type'] === 'Seq Scan' && grownTables.has(node['Relation Name'] ?? ''));
        expect(seqScans).toEqual([]);
      }
      // Count actual rows read from the grown tables (excluding Bitmap Index Scan, whose rows are counted by its parent Bitmap Heap Scan).
      const byTable: Record<string, number> = {};
      for (const node of nodes) {
        const rel = node['Relation Name'];
        if (rel === undefined || !grownTables.has(rel) || node['Node Type'] === 'Bitmap Index Scan') continue;
        byTable[rel] = (byTable[rel] ?? 0) + (node['Actual Rows'] ?? 0) * (node['Actual Loops'] ?? 1);
      }
      return byTable;
    };

    const rowsBefore = await measureStamp(false);

    // Grow immutable history: 400 historical installation assertions on another plugin + 40 extra plugin nodes.
    await owner.transaction('write', async tx => {
      const other = await startupBinding(tx, contract, 'other-history');
      const otherId = (await tx.query<{ id: string }>('SELECT id::text FROM node WHERE uid=$1::uuid', [other.binding.sourceUid])).rows[0]!.id;
      for (let i = 0; i < 400; i++) {
        await writeAssertion(tx, other.contract, {
          sort: 'vertex', kind: 'plugin', subjectId: otherId, property: 'installation', operation: 'assert', value: JSON.stringify(['historical', i]),
        });
      }
      for (let i = 0; i < 40; i++) {
        await bootstrapWriteIdentity(tx, 'plugin', newUid(), other.binding.productUid);
      }
    });
    // One call refreshes the stamp after the unrelated writes; the next call is a cache hit.
    await bind(owner, contract, 'probe');
    const rowsAfter = await measureStamp(true);

    // Rows read from every grown table by the stamp query must stay O(1) and unchanged despite 440 added historical rows/nodes.
    for (const rel of grownTables) expect(rowsAfter[rel]!).toBeLessThanOrEqual(rowsBefore[rel]!);
    expect(rowsAfter[instTable]).toBe(1);
    expect(rowsAfter.assertion).toBe(1);
    expect(rowsAfter.node).toBeLessThanOrEqual(5);
    expect(rowsAfter.edge).toBeLessThanOrEqual(10);
  } finally { await owner.close(); }
}, 60_000);

test('repeated startupBinding calls in the same transaction share staged memory and rollback discards it', async () => {
  const counted = countedOwner(await createTestDatabaseOwner());
  try {
    await expect(counted.owner.transaction('write', async tx => {
      const first = await startupBinding(tx, contract, 'probe');
      expect(counted.discovery()).toBe(1);
      expect(counted.locks()).toBe(1);
      counted.reset();
      const second = await startupBinding(tx, contract, 'probe');
      expect(second.binding.productUid).toBe(first.binding.productUid);
      expect(second.binding.sourceUid).toBe(first.binding.sourceUid);
      expect(counted.discovery()).toBe(0);
      expect(counted.locks()).toBe(0);
      expect(counted.candidates()).toBe(0);
      throw new Error('rollback-probe');
    })).rejects.toThrow('rollback-probe');
    counted.reset();
    await bind(counted.owner, contract, 'probe');
    expect(counted.discovery()).toBe(1);
    expect(counted.locks()).toBe(1);
  } finally { await counted.owner.close(); }
}, 30_000);
