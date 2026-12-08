/**
 * The completed units a fill turn reads, from one snapshot of its run (madarch-khdwz).
 *
 * A turn reads its predecessors' published units: before this change `captureRunSnapshot`
 * opened one snapshot transaction per distinct scope, and the read behind it hydrated every
 * unit of the run with all its properties and filtered to the requested scope in the
 * process. These cases hold the read that replaces it: the requested scopes are answered by
 * one snapshot of the run, the statements and rows of that read do not follow the number of
 * scopes the turn names, an inherited unit answers as a member of the run, a partial
 * predecessor keeps the end and the problems it published, and the refusal of a scope that
 * does not name one completed unit is the one the caller saw before.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test';
import { createTestDatabaseOwner, type TestDatabaseOwner } from './test-database.js';
import { countStatements } from './sql-statements.js';
import { createRunIn, fillEdge, putFillVertexIn, readRunGraphUidIn } from '../src/graph/fill-state.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { successfulPluginSnapshots, type PluginSnapshot } from '../src/graph/plugin-turns.js';
import { captureRunSnapshots } from '../src/fill/plugin-turns.js';
import type { SnapshotSource } from '../src/plugin/repository-snapshot.js';
import { EMPTY_CONTRACT } from '../src/graph/contract.js';
import { withAssertionContract } from '../src/graph/system-contract.js';
import { withManifestContract } from '../src/graph/manifest-contract.js';
import { newUid } from '../src/graph/uid.js';

/** The contract a fill's own state writes through (`src/graph/fill-state.ts`): system kinds, no catalogue. */
const CONTRACT = withAssertionContract(withManifestContract(EMPTY_CONTRACT));

interface UnitShape {
  readonly scope: string;
  readonly state?: string;
  readonly generation?: number;
  readonly name?: string;
  readonly end?: string;
  readonly problems?: number;
}

let owner: TestDatabaseOwner | undefined;

beforeAll(async () => {
  owner = await createTestDatabaseOwner({ graphContract: CONTRACT, btreeGist: true });
}, 120_000);

afterAll(async () => {
  await owner?.close();
});

function database(): TestDatabaseOwner {
  if (owner === undefined) throw new Error(`${import.meta.path}:1: the fixture did not open`);
  return owner;
}

/** One run and the units a case reads, written the way a plan and its turns leave them. */
async function runOf(runId: string, units: readonly UnitShape[]): Promise<string> {
  const store = database();
  await store.transaction('write', async (tx) => {
    await createRunIn(tx, { runId, product: 'snapshot-probe', at: 1 });
    const runUid = await readRunGraphUidIn(tx, runId);
    if (runUid === undefined) throw new Error(`${import.meta.path}:1: the fixture's run was not written`);
    for (const unit of units) {
      const unitUid = newUid();
      await putFillVertexIn(tx, 'system.unit', unitUid, {
        unit_name: unit.name ?? `plugin-turns/probe:${unit.scope}`, product_name: 'snapshot-probe', stage_name: 'plugin-turns',
        scope: unit.scope, generation: unit.generation ?? 1, state: unit.state ?? 'published',
        inputs_digest: 'probe', fence: 0, attempt: 1, retries_left: 0, retry_at: null, replacement_generation: null,
        skipped_because: null, published_at: 3, stale_at: null, updated_at: 2,
        ...(unit.end === undefined ? {} : { end_state: unit.end }),
        ...(unit.problems === undefined ? {} : { problems: unit.problems }),
      }, [fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', runUid)]);
    }
  });
  return runId;
}

/** An earlier run's published unit, linked to this run the way a fill inherits it (0039.25). */
async function inherit(runId: string, unit: UnitShape): Promise<string> {
  const store = database();
  const earlier = `${runId}-earlier`;
  await store.transaction('write', async (tx) => {
    await createRunIn(tx, { runId: earlier, product: 'snapshot-probe', at: 1 });
    const earlierUid = await readRunGraphUidIn(tx, earlier);
    const unitUid = newUid();
    if (earlierUid === undefined) throw new Error(`${import.meta.path}:1: the earlier run was not written`);
    await putFillVertexIn(tx, 'system.unit', unitUid, {
      unit_name: unit.name ?? `plugin-turns/probe:${unit.scope}`, product_name: 'snapshot-probe', stage_name: 'plugin-turns',
      scope: unit.scope, generation: unit.generation ?? 1, state: unit.state ?? 'published',
      inputs_digest: 'probe', fence: 0, attempt: 1, retries_left: 0, retry_at: null, replacement_generation: null,
      skipped_because: null, published_at: 3, stale_at: null, updated_at: 2,
    }, [fillEdge('system.unit-run', 'system.unit', unitUid, 'system.run', earlierUid)]);
    const runUid = await readRunGraphUidIn(tx, runId);
    if (runUid === undefined) throw new Error(`${import.meta.path}:1: the run was not written`);
    await publishGraphDrafts(tx, CONTRACT, { vertices: [], removals: [], edges: [{
      kind: 'system.run-inherited-unit', discriminator: unitUid,
      from: { kind: 'system.run', uid: runUid, key: {} }, to: { kind: 'system.unit', uid: unitUid, key: {} },
      producer: 'snapshot-probe', producerVersion: '1',
    }] });
  });
  return unit.scope;
}

/** A source of snapshots a turn's cache hangs on: one object is one run's cache, so every case makes its own. */
function source(): SnapshotSource {
  return {
    pins: async () => [],
    open: async () => { throw new Error(`${import.meta.path}:1: this read opens no repository`); },
  };
}

/** Counts the statements and rows one read sends, on the owner the product is given. */
function counter(): (work: () => Promise<unknown>) => Promise<{ statements: number; rows: number }> {
  const tally = countStatements(database());
  return async (work) => {
    tally.reset();
    await work();
    return { statements: tally.statements, rows: tally.rows };
  };
}

test('one snapshot answers several predecessor scopes, and three scopes cost what one costs', async () => {
  const run = await runOf('probe-many', [{ scope: 'a' }, { scope: 'b' }, { scope: 'c' }, { scope: 'unrequested' }]);
  const measure = counter();
  let several: ReadonlyMap<string, { unitUid: string; validAt: string }> = new Map();
  const three = await measure(async () => { several = await successfulPluginSnapshots(owner!, run, ['a', 'b', 'c']); });
  const one = await measure(async () => await successfulPluginSnapshots(owner!, run, ['a']));
  expect([...several.keys()]).toEqual(['a', 'b', 'c']);
  // One read of the run answers three scopes: a turn's capture costs what one scope costs, not three reads.
  expect(three.statements).toBe(one.statements);
  expect(three.rows).toBeLessThan(one.rows * 2);
  // A scope the turn names three times is one answer from the same snapshot, never three reads of the run.
  const shared = await measure(async () => await successfulPluginSnapshots(owner!, run, ['a', 'a', 'a']));
  expect(shared).toEqual(one);
  // The same scope answers the same unit from one snapshot as from its own: the boundary is the read's, never the unit's.
  expect((await successfulPluginSnapshots(owner!, run, ['a'])).get('a')!.unitUid).toBe(several.get('a')!.unitUid);
  // The boundary is the one transaction's: every scope of one read reports the same instant.
  expect(new Set([...several.values()].map(answer => answer.validAt)).size).toBe(1);
}, 60_000);

test('a scope read in flight is one snapshot, and a scope already answered needs no store', async () => {
  const measure = counter();
  // What one uncached read of one scope costs, on a run and a cache of its own.
  const cold = await runOf('probe-cold', [{ scope: 'shared' }]);
  const one = await measure(async () => await captureRunSnapshots({ owner: database(), snapshots: source() }, cold, ['shared']));
  // Two turns waiting on the same unpublished answer share it: the unfinished read is in the cache before it is awaited.
  const run = await runOf('probe-cached', [{ scope: 'shared' }]);
  const snapshots = source();
  let pair: readonly [ReadonlyMap<string, PluginSnapshot>, ReadonlyMap<string, PluginSnapshot>] = [new Map(), new Map()];
  const both = await measure(async () => {
    pair = await Promise.all([
      captureRunSnapshots({ owner: database(), snapshots }, run, ['shared']),
      captureRunSnapshots({ owner: database(), snapshots }, run, ['shared']),
    ]);
  });
  expect(both.statements).toBe(one.statements);
  // One answer and one boundary: the second turn reads the snapshot the first one opened, never a second one.
  expect(pair[1].get('shared')).toBe(pair[0].get('shared'));
  // A turn after the read finished asks the store nothing at all.
  let late: ReadonlyMap<string, PluginSnapshot> = new Map();
  const later = await measure(async () => { late = await captureRunSnapshots({ owner: database(), snapshots }, run, ['shared']); });
  expect(later.statements).toBe(0);
  expect(later.rows).toBe(0);
  expect(late.get('shared')).toBe(pair[0].get('shared'));
}, 60_000);

test('the units a read does not name cost their membership and no property of their own', async () => {
  const measure = counter();
  const narrow = await runOf('probe-narrow', [{ scope: 'wanted' }, { scope: 'other' }]);
  const wide = await runOf('probe-wide', [
    { scope: 'wanted' }, { scope: 'other' },
    ...Array.from({ length: 20 }, (_, index) => ({ scope: `quiet-${String(index)}` })),
  ]);
  const small = await measure(async () => await successfulPluginSnapshots(owner!, narrow, ['wanted']));
  const large = await measure(async () => await successfulPluginSnapshots(owner!, wide, ['wanted']));
  const answer = await successfulPluginSnapshots(owner!, wide, ['wanted']);
  expect(answer.get('wanted')!.unitUid).toMatch(/^[0-9a-f-]{36}$/);
  expect([...answer.keys()]).toEqual(['wanted']);
  // Twenty units the read does not name cost their twenty membership edges and not one of their properties.
  expect(large.statements).toBe(small.statements);
  expect(large.rows - small.rows).toBeLessThanOrEqual(22);
}, 60_000);

test('an inherited unit answers as a member of the run, and a published unit the run does not hold does not answer', async () => {
  const run = await runOf('probe-inherited', [{ scope: 'own' }]);
  const inherited = await inherit(run, { scope: 'from-earlier-run' });
  const answers = await successfulPluginSnapshots(owner!, run, ['own', inherited]);
  expect([...answers.keys()]).toEqual(['own', 'from-earlier-run']);
  expect(answers.get('own')!.unitUid).not.toBe(answers.get('from-earlier-run')!.unitUid);
  // This run holds neither its earlier run's own units nor a published unit it did not inherit.
  await expect(successfulPluginSnapshots(owner!, run, ['not-in-this-run'])).rejects.toThrow('expected one completed graph unit probe-inherited/not-in-this-run, found 0');
}, 60_000);

test('a partial predecessor keeps the end and the problems it published, and a failed one does not answer', async () => {
  const run = await runOf('probe-partial', [{ scope: 'partial', end: 'partial', problems: 3 }, { scope: 'failed', state: 'failed' }]);
  const answers = await successfulPluginSnapshots(owner!, run, ['partial']);
  expect(answers.get('partial')!.end).toBe('partial');
  expect(answers.get('partial')!.problems).toBe(3);
  await expect(successfulPluginSnapshots(owner!, run, ['failed'])).rejects.toThrow('expected one completed graph unit probe-partial/failed, found 0');
}, 60_000);

test('a scope that names two completed units is refused with the number it found', async () => {
  const run = await runOf('probe-ambiguous', [
    { scope: 'twice', generation: 1 },
    { scope: 'twice', generation: 2, name: 'plugin-turns/probe:twice#2' },
  ]);
  await expect(successfulPluginSnapshots(owner!, run, ['twice'])).rejects.toThrow('expected one completed graph unit probe-ambiguous/twice, found 2');
}, 60_000);
