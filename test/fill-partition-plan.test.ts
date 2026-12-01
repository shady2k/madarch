import { expect, test } from 'bun:test';
import { partitionChildren, planLevels } from '../src/fill/plugin-turns.js';
import { generatedTableName, type GraphContract } from '../src/graph/contract.js';
import { sealSplitIn, writeOrchestration } from '../src/graph/fill-orchestration.js';
import { advanceUnitIn, createRun, createUnitIn, readUnitGraphUidIn } from '../src/graph/fill-state.js';
import { pluginPartitionOutcome } from '../src/graph/plugin-turns.js';
import { bindWriteCapability, publishGraphDrafts } from '../src/graph/write.js';
import { createTestDatabaseOwner } from './test-database.js';
import { bindTestWriteCapability } from './write-capability-fixture.js';

// ---------------------------------------------------------------------------------------------
// The plan of a partitioned kind: it reaches one partition per leaf, at the depth its own size
// needs, and it is sealed at the fan-out the run holds (madarch-47vw.8, ALX-2118).
// ---------------------------------------------------------------------------------------------

/** The partitions of one planned kind, each key standing for one file. */
const partitionsOf = (count: number): readonly { readonly keys: readonly { readonly path: string }[] }[] =>
  Array.from({ length: count }, (_value, index) => ({ keys: [{ path: `file-${String(index).padStart(5, '0')}` }] }));

/** What a child of the tree holds: the partitions it may run, and the levels the plan may reach. */
interface TreeScope {
  readonly keys?: readonly { readonly path: string }[];
  readonly partitions?: readonly { readonly keys: readonly { readonly path: string }[] }[];
  readonly levels?: number;
  readonly remaining?: number;
}

/**
 * Walks the tree exactly as the stage does: a node that holds more than one partition splits, a node that holds one
 * is a leaf and runs it. The levels a branch may still spend are the ones the plan carries down with the scope.
 */
function walk(partitions: readonly { readonly keys: readonly { readonly path: string }[] }[], fanout: number, levels: number): { readonly leaves: readonly (readonly { readonly path: string }[])[]; readonly deepest: number } {
  const leaves: (readonly { readonly path: string }[])[] = [];
  let deepest = 0;
  let frontier: { readonly depth: number; readonly partitions: readonly { readonly keys: readonly { readonly path: string }[] }[] }[] = [{ depth: 0, partitions }];
  while (frontier.length > 0) {
    const next: typeof frontier = [];
    for (const node of frontier) {
      if (node.partitions.length === 1) {
        leaves.push(node.partitions[0]!.keys);
        deepest = Math.max(deepest, node.depth);
        continue;
      }
      for (const child of partitionChildren(`${'disk:code.file'}${'#level'.repeat(node.depth)}`, 'run-1', node.partitions, fanout, levels)) {
        const scope = JSON.parse(child.scope) as TreeScope;
        next.push({ depth: node.depth + 1, partitions: scope.partitions ?? [{ keys: scope.keys ?? [] }] });
      }
    }
    frontier = next;
  }
  return { leaves, deepest };
}

test('a plan of 3,000 partitions reaches one partition per leaf, at the depth its own size needs', () => {
  const all = partitionsOf(3_000);
  const fanout = 8;
  const levels = planLevels(all.length, fanout);
  // The levels the plan needs: the size halved as often as it takes to reach a single partition.
  expect(levels).toBe(4);
  const { leaves, deepest } = walk(all, fanout, levels);
  // The tree spends exactly the levels the plan's own size needs, and no more: a plan of any size has a finite depth.
  expect(deepest).toBe(levels);
  // Every leaf holds one partition, and every partition lands in exactly one leaf, in the plan's own order.
  expect(leaves).toHaveLength(all.length);
  expect(leaves.flatMap((leaf) => leaf.map((key) => key.path))).toEqual(all.flatMap((partition) => partition.keys.map((key) => key.path)));
});

test('the tree is sealed at the fan-out the run holds, and each branch carries the levels it may spend', () => {
  const all = partitionsOf(513);
  const fanout = 2;
  const levels = 10;
  const children = partitionChildren('disk:code.file', 'run-1', all, fanout, levels);
  // The run's own fan-out and not the stage's default: a split that seals more children than the run allows is refused.
  expect(children.length).toBeLessThanOrEqual(fanout);
  const scopes = children.map((child) => JSON.parse(child.scope) as TreeScope);
  // Every branch carries the plan's depth and the levels it may still spend.
  expect(scopes.every((scope) => scope.levels === levels)).toBe(true);
  expect(scopes.filter((scope) => scope.partitions !== undefined).every((scope) => (scope.remaining ?? 0) > 0)).toBe(true);
  // The plan's branches hold every partition between them, and none of them twice.
  const held = scopes.flatMap((scope) => (scope.partitions ?? [{ keys: scope.keys ?? [] }]).flatMap((partition) => partition.keys.map((key) => key.path)));
  expect(held).toHaveLength(all.length);
  expect(new Set(held).size).toBe(all.length);
});

test('the levels a list needs are the ones its own size asks for', () => {
  expect(planLevels(1, 8)).toBe(0);
  expect(planLevels(8, 8)).toBe(1);
  expect(planLevels(9, 8)).toBe(2);
  expect(planLevels(512, 8)).toBe(3);
  expect(planLevels(513, 8)).toBe(4);
  expect(planLevels(3_000, 8)).toBe(4);
  expect(planLevels(10_001, 8)).toBe(5);
  // A fan-out of one cannot descend: the size never becomes smaller than itself.
  expect(planLevels(2, 1)).toBe(Number.POSITIVE_INFINITY);
});

test('joining a nested split counts each published subject once', async () => {
  const kind = 'fixture.item';
  const link = 'fixture.link';
  const contract: GraphContract = {
    vertex: [{ name: kind, table: generatedTableName(kind, 'vertex'), key: ['name'], capability: 'reader', fields: [{ name: 'name', type: 'text' }] }],
    edge: [{ name: link, table: generatedTableName(link, 'edge'), from: [kind], to: [kind],
      capability: 'reader', repeats: false, cardinality: { from: 'many', to: 'many' },
      labels: { en: { out: 'links', in: 'linked by' }, ru: { out: 'связывает', in: 'связан' } }, fields: [] }],
    dictionary: [],
  };
  const owner = await createTestDatabaseOwner({ graphContract: contract });
  try {
    const runId = 'nested-plan';
    const product = 'fixture';
    const at = 1_700_000_000_000;
    await createRun(owner, { runId, product, at });
    const generation = 1;
    await writeOrchestration(owner, async tx => {
      for (const unitId of ['root', 'part', 'middle', 'left', 'right', 'unrelated']) {
        await createUnitIn(tx, { unitId, runId, product, stageId: 'usage', scopeKey: unitId, inputsDigest: 'fixture', retries: 0, at });
      }
      for (const [parentUnitId, children] of [['root', ['part']], ['part', ['middle']], ['middle', ['left', 'right']]] as const) {
        await sealSplitIn(tx, { parentUnitId, parentGeneration: generation, children: children.map(unitId => ({ unitId, generation })), at });
      }
    });
    for (const [unitId, names] of [['left', ['shared']], ['right', ['shared', 'other']], ['unrelated', ['outside']]] as const) {
      await owner.transaction('write', async tx => {
        const unitUid = (await readUnitGraphUidIn(tx, unitId, generation))!;
        const binding = await bindTestWriteCapability(tx, contract);
        bindWriteCapability(tx, { ...binding, unitUid });
        const shared = { kind, key: { name: 'shared' } };
        await publishGraphDrafts(tx, contract, {
          vertices: names.map(name => ({ kind, key: { name }, values: {}, producer: 'fixture', producerVersion: '1' })),
          edges: unitId === 'unrelated' ? [] : [{ kind: link, from: shared, to: shared, producer: 'fixture', producerVersion: '1' }],
          removals: [],
        });
      });
    }
    for (const unitId of ['left', 'right', 'middle', 'part']) {
      await writeOrchestration(owner, async tx => {
        expect((await advanceUnitIn(tx, { unitId, event: { type: 'admit', at: at + 1, generation } })).ok).toBe(true);
        expect((await advanceUnitIn(tx, { unitId, event: { type: 'start', at: at + 2, generation, fence: 1 } })).ok).toBe(true);
        expect((await advanceUnitIn(tx, { unitId, event: { type: 'complete', at: at + 3, generation, fence: 1 } })).ok).toBe(true);
      });
    }
    const outcome = await pluginPartitionOutcome(owner, [{ runId, unitId: 'part', generation }]);
    expect(outcome).toMatchObject({ complete: true, produced: 3, problems: 0 });
  } finally { await owner.close(); }
});
