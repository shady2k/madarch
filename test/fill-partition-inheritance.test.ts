/**
 * What a repeat fill owes an unchanged repository (madarch-aljjs): the partitions a deterministic producer enumerated are
 * the same work, so a later fill inherits them instead of reading every file again, and the run's own count of written
 * entities answers nothing was created or updated. The fixture is the fill's existing one over a product with one linked
 * repository, grown with a producer that enumerates one partition per file of the pinned tree.
 */
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readProgress, readRunEntityCounts } from '../src/graph/fill-orchestration.js';
import { createStagesFill } from '../src/product/fill-stages.js';
import type { UnitRef } from '../src/fill/orchestrator.js';
import { prepareTestStore } from './test-database.js';
import { fixture, open } from './plugin-fill-scenario-fixture.js';

/** One commit in the fixture product's own repository. */
function commitToProduct(product: string, message: string): void {
  const git = (...args: string[]) => execFileSync('git', ['-C', product, ...args], { encoding: 'utf8', stdio: 'pipe' });
  git('add', '-A');
  git('-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', message);
}

/** The partitioned repository unit the fixture's producer plans, as the run's seams name it. */
const UNIT: UnitRef = { stageId: 'plugin-turns', stageUnitId: 'scenarios:File', unitId: 'plugin-turns/scenarios:File', scope: 'File', generation: 1 };

test('a repeat fill over an unchanged repository inherits the partitioned repository and writes no entity', async () => {
  const f = fixture('partitioned-repository');
  const { owner, run, rows } = await open(f);
  try {
    const first = await run('File', 'partition-1');
    expect(first).toMatchObject({ ok: true, state: 'succeeded' });
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/one.md', 'docs/three.md', 'docs/two.md']);
    // The owner's own repeat (madarch-aljjs): the product's repository gained a commit of its own files while the linked
    // repository did not move. A plugin turn enumerates the linked repositories and never the product's own checkout
    // (ALX-1937), so the partitions it published are the same work.
    writeFileSync(join(f.product, 'docs/authored-page.md'), '# An authored page\n');
    commitToProduct(f.product, 'an authored page');

    const second = await run('File', 'partition-2');
    expect(second).toMatchObject({ ok: true, state: 'succeeded' });
    const events = await readProgress(owner, 'partition-2');
    // The producer's unit stands on the same key, so the run inherits it: no plugin turn starts, and no partition child
    // is sealed for the files it published. The barrier is the run's own unit and runs in every run.
    expect(events.filter((event) => event.kind === 'unit-inherited').map((event) => event.unitId)).toContain('plugin-turns/scenarios:File');
    expect([...new Set(events.filter((event) => event.kind === 'unit-started').map((event) => event.unitId))]).toEqual(['plugin-turns/finalize-retirements']);
    expect(events.filter((event) => event.kind === 'unit-stale' && event.unitId !== 'plugin-turns/finalize-retirements')).toEqual([]);
    // The screen counts the run's own work: nothing was created, nothing was updated, and the inherited facts still stand.
    expect(await readRunEntityCounts(owner, 'partition-2')).toEqual({ producers: [], totals: [] });
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/one.md', 'docs/three.md', 'docs/two.md']);

    // And with no commit at all the same key stands as it stood.
    const third = await run('File', 'partition-3');
    expect(third).toMatchObject({ ok: true, state: 'succeeded' });
    expect((await readProgress(owner, 'partition-3')).filter((event) => event.kind === 'unit-inherited').map((event) => event.unitId)).toContain('plugin-turns/scenarios:File');
    expect(await readRunEntityCounts(owner, 'partition-3')).toEqual({ producers: [], totals: [] });
  } finally { await owner.close(); }
}, 180_000);

test("a plugin turn's named inputs name the linked repositories and its own lock, never the product's own checkout", async () => {
  const f = fixture('partitioned-repository');
  const { owner } = await open(f);
  try {
    const inputs = async () => {
      const fill = await createStagesFill({ product: f.product, database: owner, prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); } });
      return await fill.wiring.inputs(UNIT);
    };
    const first = await inputs();
    // What the plugins enumerate is named, and what the unit runs: the plugin's own lock.
    expect(Object.keys(first).sort()).toEqual(['plugin', 'repositories', 'stages']);
    expect(first['plugin']).toContain('scenarios@1.0.0+');
    // A commit to the product's own files that moves no plugin closure is no movement of what the plugins read: the
    // product's own checkout is pinned so the manifests are read and reaches no producer of code (ALX-1937).
    writeFileSync(join(f.product, 'docs/authored-page.md'), '# An authored page\n');
    commitToProduct(f.product, 'an authored page');
    expect(await inputs()).toEqual(first);
    // A moved lock is that plugin's work, and no other input of the unit moved with it.
    const lock = join(f.product, 'madarch', 'plugins.lock');
    writeFileSync(lock, readFileSync(lock, 'utf8').replace(/closure: [0-9a-f]{64}/, `closure: ${'f'.repeat(64)}`));
    commitToProduct(f.product, 'the plugin moves');
    const moved = await inputs();
    expect(moved['plugin']).not.toEqual(first['plugin']);
    expect(moved['repositories']).toEqual(first['repositories']);
    expect(moved['stages']).toEqual(first['stages']);
  } finally { await owner.close(); }
}, 60_000);
