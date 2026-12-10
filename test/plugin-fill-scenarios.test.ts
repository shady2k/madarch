import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { StoredAssertion } from '../src/graph/assertion-read.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import type { ProgressSink } from '../src/fill/orchestrator.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { edgeRowsIn } from '../src/graph/fill-state.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { readFillRunDetail } from '../src/knowledge/fill-runs.js';
import { readKindsAssertions } from '../src/graph/records.js';
import { fixture, open } from './plugin-fill-scenario-fixture.js';

async function expectOutputOperation(owner: DatabaseOwner, kind: string, assertion: StoredAssertion | undefined) {
  if (!assertion?.unit) throw new Error(`${kind}.text has no published unit lineage`);
  const { operationUid, author: authorUid, unit: unitUid } = assertion;
  await owner.transaction('snapshot', async tx => {
    const [[operation] = [], [plugin] = [], [unit] = []] = await readKindsAssertions(tx, [
      { sort: 'vertex', kind: 'system.operation', fields: ['key'], subjectUids: [operationUid] },
      { sort: 'vertex', kind: 'plugin', fields: ['label'], subjectUids: [authorUid] },
      { sort: 'vertex', kind: 'system.unit', fields: ['unit_name'], subjectUids: [unitUid] },
    ]);
    expect(operation?.values.key).toEqual(expect.any(String));
    expect(plugin?.values.label).toBe('scenarios');
    expect(unit?.values.unit_name).toBe(`plugin-turns/scenarios:${kind}`);
    const [authors, units] = await Promise.all([
      edgeRowsIn(tx, 'system.operation-author', 'from', [operation!.id]),
      edgeRowsIn(tx, 'system.operation-unit', 'from', [operation!.id]),
    ]);
    const [activeAuthors, activeUnits] = await readKindsAssertions(tx, [
      { sort: 'edge', kind: 'system.operation-author', fields: [], subjectIds: authors.map(edge => edge.id) },
      { sort: 'edge', kind: 'system.operation-unit', fields: [], subjectIds: units.map(edge => edge.id) },
    ]);
    expect(activeAuthors!.map(edge => edge.to)).toEqual([plugin!.id]);
    expect(activeUnits!.map(edge => edge.to)).toEqual([unit!.id]);
  });
}

test('one multi-output process reads X for A and Y for B without selecting the other branch', async () => {
  const f = fixture('multi'); const { owner, run, rows } = await open(f);
  try {
    const a = await run('A', 'only-a'); expect(a.ok).toBe(true); if (!a.ok) throw new Error(JSON.stringify(a));
    expect(a.state).toBe('succeeded');
    expect(a.units.filter(unit => unit.stageId === 'plugin-turns').map(unit => unit.unitId).sort()).toEqual(['plugin-turns/finalize-retirements', 'plugin-turns/scenarios:A', 'plugin-turns/scenarios:X']);
    expect(await rows('A')).toEqual([expect.objectContaining({ text: 'authored X' })]);
    expect(await rows('Y')).toEqual([]); expect(await rows('B')).toEqual([]);
    const b = await run('B', 'only-b'); expect(b.ok).toBe(true); if (!b.ok) throw new Error(JSON.stringify(b));
    expect(b.state).toBe('succeeded');
    expect(await rows('B')).toEqual([expect.objectContaining({ text: 'authored Y' })]);
    const outcomes = await readProducerOutcomes(owner, { runId: 'only-b' });
    // The run's barrier is a producer unit of this stage too, and it deferred nothing here (ALX-2108).
    expect(outcomes.map(outcome => outcome.kind).sort()).toEqual(['B', 'Y', 'finalize-retirements']);
    for (const kind of ['X', 'A', 'Y', 'B']) {
      const [output] = await rows(kind);
      await expectOutputOperation(owner, kind, output?.assertions.find(assertion => assertion.property === 'text'));
    }
  } finally { await owner.close(); }
}, 300_000);

test.each(['unselected-write', 'undeclared-read'] as const)('real plugin %s fails without publishing forbidden or selected output, and its sink hears the durable record', async mode => {
  const f = fixture(mode); const { owner, run, rows } = await open(f);
  const target = mode === 'unselected-write' ? 'Files' : 'A';
  const heard: Parameters<ProgressSink>[0][] = [];
  try {
    // Keep the retry attempts for these deterministic violations and skip the backoff between them.
    const result = await run(target, mode, { limits: { retryDelayMs: 0 }, sink: event => { heard.push(event); } });
    expect(result.ok && result.state === 'succeeded').toBe(false);
    expect(await rows(target)).toEqual([]);
    if (mode === 'unselected-write') expect(await rows('Summary')).toEqual([]);
    else { expect(await rows('Y')).toEqual([]); expect(await rows('X')).toHaveLength(1); }
    const outcomes = await readProducerOutcomes(owner, { runId: mode });
    expect(outcomes).toEqual(expect.arrayContaining([expect.objectContaining({ kind: target, outcome: 'failed' })]));
    expect(outcomes.find(outcome => outcome.kind === target)?.reason).toContain(mode === 'unselected-write'
      ? 'the plugin declares no vertex kind "Summary"; it declares Files'
      : 'undeclared catalogue read of Y; declare this input in produces[].reads');
    expect(await readProducerOutcomes(owner, { runId: mode })).toEqual(outcomes);
    // The sink hears the run's durable record whole: every event, in its order, the failed unit's included.
    const durable = await readProgress(owner, mode);
    expect(heard).toEqual([...durable]);
    expect(heard.filter(event => event.kind === 'unit-failed')).toEqual(durable.filter(event => event.kind === 'unit-failed'));
    expect(durable.some(event => event.kind === 'unit-failed')).toBe(true);
  } finally { await owner.close(); }
}, 300_000);

/** Product metadata still uses real Git; only the producer's system-tool probe is unavailable/old. */
test.each(['unavailable', 'old'] as const)('system Git %s fails each Git output durably while an unrelated producer publishes', async mode => {
  const f = fixture('system-git');
  const { owner, run, rows } = await open(f);
  const previousPath = process.env.PATH;
  const realGit = Bun.which('git');
  if (realGit === null) throw new Error('fixture setup requires Git');
  const bin = join(f.home, 'git-probe'); mkdirSync(bin);
  const executable = join(bin, 'git');
  writeFileSync(executable, `#!/bin/sh\nif [ "$1" = "--version" ]; then\n${mode === 'old' ? 'echo "git version 2.30.5"' : 'echo "git unavailable for producer" >&2; exit 127'}\nelse\nexec ${JSON.stringify(realGit)} "$@"\nfi\n`);
  chmodSync(executable, 0o755);
  process.env.PATH = `${bin}:${previousPath ?? ''}`;
  try {
    const runId = `system-git-${mode}`;
    const result = await run(['X', 'Y', 'Healthy'], runId);
    expect(result.ok).toBe(true); if (!result.ok) throw new Error(JSON.stringify(result));
    expect(result.state).not.toBe('succeeded');
    // The owner's final-run rule leaves no blocked unit: the failed plugin's dependants are skipped-because.
    for (const kind of ['X', 'Y']) {
      expect(result.units.find(unit => unit.unitId === `plugin-turns/scenarios:${kind}`)?.state).toBe('skipped');
    }
    expect(await rows('X')).toEqual([]); expect(await rows('Y')).toEqual([]);
    expect(await rows('Healthy')).toEqual([expect.objectContaining({ text: 'still filled' })]);
    const retried = (await readProgress(owner, runId)).filter(event => event.kind === 'unit-retried');
    expect(retried).toEqual([]);
    const outcomes = await readProducerOutcomes(owner, { runId });
    // Dependants skipped by the failed plugin publish no outcome; the unrelated producer still does.
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0]).toMatchObject({ plugin: 'healthy', kind: 'Healthy', outcome: 'completed', produced: 1 });
    // Read completion metadata again in a separate committed transaction: failures are not private drafts.
    expect(await readProducerOutcomes(owner, { runId })).toEqual(outcomes);
  } finally {
    if (previousPath === undefined) delete process.env.PATH; else process.env.PATH = previousPath;
    await owner.close();
  }
}, 300_000);

test('real plugin turns settle ordering dependencies and admit required roles against the pinned graph', async () => {
  const f = fixture('key-parents');
  const { owner, run, rows, contract } = await open(f);
  const seed = async (vertices: Parameters<typeof publishGraphDrafts>[2]['vertices']) => {
    await owner.transaction('write', async tx => {
      const installed = await startupBinding(tx, contract, 'scenario-input');
      await publishGraphDrafts(tx, installed.contract, { vertices, removals: [] });
    });
  };
  const fact = { producer: 'scenario-input', producerVersion: '1' };
  try {
    await seed([
      { kind: 'Anchor', key: { id: 'existing' }, ...fact },
      { kind: 'Repository', key: { name: 'unlinked' }, ...fact },
      { kind: 'File', key: { path: 'foreign.md' }, keyEdges: {
        'file-repository': { kind: 'Repository', key: { name: 'unlinked' } },
      }, ...fact },
    ]);
    const turnId = (kind: string) => `plugin-turns/scenarios:${kind}`;
    const detailOf = async (target: string | string[], runId: string) => {
      const answer = await run(target, runId);
      if (!answer.ok) throw new Error(JSON.stringify(answer));
      const detail = await readFillRunDetail(owner, runId, { now: Date.now(), detail: true });
      if (detail === null || !('units' in detail)) throw new Error(`Run ${runId} has no detail`);
      return detail;
    };
    const blocked = async (detail: Awaited<ReturnType<typeof detailOf>>, child: string) => {
      const progress = await readProgress(owner, detail.runId);
      const unit = detail.units.find(one => one.unitId === turnId(child));
      expect(unit).toMatchObject({ attempts: 0, blockedBecause: expect.any(String) });
      expect(progress.some(event => event.unitId === turnId(child) && event.kind === 'unit-blocked')).toBe(true);
      expect(progress.some(event => event.unitId === turnId(child) && event.kind === 'unit-admitted')).toBe(false);
      return unit!.wait;
    };
    const first = await detailOf(['Ordering', 'Required'], 'key-parents-missing');
    expect(first.outcomes).toContainEqual(expect.objectContaining({ kind: 'Parent', outcome: 'abstained' }));
    expect(first.units.find(one => one.unitId === turnId('Ordering'))?.status).toBe('published');
    expect(await rows('Ordering')).toEqual([expect.objectContaining({ text: 'turn ran' })]);
    expect(first).toMatchObject({
      state: 'completed_partial',
      error: expect.stringContaining('plugin-turns/scenarios:Required'),
    });
    expect(await blocked(first, 'Required')).toMatchObject({
      cause: 'missing-parent', parentKind: 'Alternative', parentKinds: ['Alternative', 'Parent'],
      producers: [{ unitId: turnId('Parent'), generation: 1, outcome: 'abstained' }],
    });
    const foreign = await detailOf('FileChild', 'key-parents-foreign');
    expect(foreign.state).toBe('succeeded');
    expect(foreign.units.find(unit => unit.unitId === turnId('FileChild'))).not.toHaveProperty('wait');
    expect(foreign.outcomes).toContainEqual(expect.objectContaining({
      kind: 'FileChild', outcome: 'inapplicable', reason: 'Required parent role is not applicable: File',
    }));
    expect(await rows('FileChild')).toEqual([]);
    const empty = await detailOf('EmptyChild', 'key-parents-empty');
    expect(await blocked(empty, 'EmptyChild')).toMatchObject({
      cause: 'missing-parent', parentKind: 'A is missing',
      producers: [{ unitId: turnId('A is missing'), generation: 1, outcome: 'empty' }],
    });

    await seed([{ kind: 'Alternative', key: { id: 'existing' }, ...fact }]);
    f.advance();
    const standing = await detailOf('Required', 'key-parents-standing');
    expect(await rows('Alternative')).toEqual([expect.objectContaining({ id: 'existing' })]);
    if (!standing.units.some(unit => unit.unitId === turnId('Required') && unit.status === 'published')) {
      throw new Error(JSON.stringify({ state: standing.state, units: standing.units, outcomes: standing.outcomes }));
    }
    expect(await rows('Required')).toEqual([expect.objectContaining({ text: 'turn ran' })]);
    expect(standing.outcomes).toContainEqual(expect.objectContaining({ kind: 'Parent', outcome: 'abstained' }));
  } finally { await owner.close(); }
}, 180_000);
