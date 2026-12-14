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
import { parse, stringify } from 'yaml';
import { readProgress, readRunEntityCounts } from '../src/graph/fill-orchestration.js';
import { publishedFixtureStages as createStagesFill } from './fill-publication-fixture.js';
import type { UnitRef } from '../src/fill/orchestrator.js';
import { prepareTestStore } from './test-database.js';
import { readFolderManifestText, writeFolderManifest } from './catalog-folder-fixture.js';
import { fixture, open, publishSnapshot } from './plugin-fill-scenario-fixture.js';

/** One commit in the fixture product's own repository. */
function commitToProduct(product: string, message: string): void {
  const git = (...args: string[]) => execFileSync('git', ['-C', product, ...args], { encoding: 'utf8', stdio: 'pipe' });
  git('add', '-A');
  git('-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', message);
}

/** One product declaration edit: the paths a kind's producer leaves out, as its catalogue declaration writes them. */
function declareExclude(product: string, kind: string, patterns: readonly string[]): void {
  const manifest = parse(readFolderManifestText(product)) as { kinds: Record<string, Record<string, unknown>> };
  writeFolderManifest(product, stringify({ ...manifest, kinds: { ...manifest.kinds, [kind]: { ...manifest.kinds[kind], exclude: [...patterns] } } }, { lineWidth: 0 }));
  commitToProduct(product, `the kind ${kind} leaves out ${patterns.join(', ')}`);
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
    // What the plugins enumerate is named, what the unit runs, and the product's declarations that shape the request.
    expect(Object.keys(first).sort()).toEqual(['declarations', 'plugin', 'repositories', 'stages']);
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
    expect(moved['declarations']).toEqual(first['declarations']);
  } finally { await owner.close(); }
}, 60_000);

test('a declaration that shapes the plugin request moves the unit, where a page of the product keeps it', async () => {
  const f = fixture('partitioned-repository');
  const { owner, run } = await open(f);
  try {
    expect(await run('File', 'declaration-1')).toMatchObject({ ok: true, state: 'succeeded' });
    const declared = async () => {
      const fill = await createStagesFill({ product: f.product, database: owner, prepareContract: async (contract) => { await prepareTestStore(owner, { contract }); } });
      return await fill.wiring.inputs(UNIT);
    };
    const before = await declared();
    // A page of the product's own files shapes no request: the unit stands on the same key and inherits.
    writeFileSync(join(f.product, 'docs/authored-page.md'), '# An authored page\n');
    commitToProduct(f.product, 'an authored page');
    expect(await declared()).toEqual(before);

    // The kind's own `exclude` is what the producer is asked for, so the generation it published no longer stands: the
    // plugin runs again and applies the new exclusion (madarch-aljjs, the review of ALX-3450).
    declareExclude(f.product, 'File', ['docs/private/**']);
    const moved = await declared();
    expect(moved['declarations']).not.toEqual(before['declarations']);
    expect(moved['plugin']).toEqual(before['plugin']);
    expect(moved['repositories']).toEqual(before['repositories']);
    expect(moved['stages']).toEqual(before['stages']);

    expect(await run('File', 'declaration-2')).toMatchObject({ ok: true, state: 'succeeded' });
    const events = await readProgress(owner, 'declaration-2');
    expect(events.filter((event) => event.kind === 'unit-inherited').map((event) => event.unitId)).not.toContain('plugin-turns/scenarios:File');
    expect(events.filter((event) => event.kind === 'unit-started').map((event) => event.unitId)).toContain('plugin-turns/scenarios:File');
  } finally { await owner.close(); }
}, 180_000);

test('a moved commit of the linked repository replaces the producer, and its partitions follow the new tree', async () => {
  const f = fixture('partitioned-repository');
  const { owner, run, rows, contract } = await open(f);
  try {
    expect(await run('File', 'pin-1')).toMatchObject({ ok: true, state: 'succeeded' });
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/one.md', 'docs/three.md', 'docs/two.md']);
    // A page the plugin has never seen: the linked repository gains it after the plugin is installed, and the pin moves.
    f.advance('docs/four.md', 'Authored page four.\n');
    await publishSnapshot(owner, contract, ['Authored page four.\n']);

    expect(await run('File', 'pin-2')).toMatchObject({ ok: true, state: 'succeeded' });
    // The producer enumerates the tree it is pinned to: the moved pin is one partition more, not the three it was given.
    expect((await rows('File')).map((row) => row['path']).sort()).toEqual(['docs/four.md', 'docs/one.md', 'docs/three.md', 'docs/two.md']);
    const events = await readProgress(owner, 'pin-2');
    expect(events.filter((event) => event.kind === 'unit-inherited').map((event) => event.unitId)).not.toContain('plugin-turns/scenarios:File');
    expect(events.filter((event) => event.kind === 'unit-started').map((event) => event.unitId)).toContain('plugin-turns/scenarios:File');
  } finally { await owner.close(); }
}, 180_000);
