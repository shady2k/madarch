import { expect, test } from 'bun:test';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import type { StoredAssertion } from '../src/graph/assertion-read.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import type { ProgressSink } from '../src/fill/orchestrator.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { edgeRowsIn } from '../src/graph/fill-state.js';
import { readKindsAssertions } from '../src/graph/records.js';
import { storedApplicability } from '../src/graph/applicability.js';
import type { PluginAgentOptions } from '../src/plugin/agent.js';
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

test('a second pinned fill withdraws producer and profile absence before running the dependent agent turn', async () => {
  const f = fixture('applicability');
  const { owner, run, rows, contract } = await open(f);
  const pluginAgent: PluginAgentOptions = {
    adapter: { id: 'local-fixture', command: process.execPath, args: [] },
    connect: async () => { throw new Error(`${import.meta.path}:1: the fixture plugin must use its local extractor`); },
  };
  try {
    const first = await run(['X', 'B', 'Other'], 'fixture-empty', { pluginAgent });
    expect(first).toMatchObject({ ok: true, state: 'succeeded' });
    const outcomes = await readProducerOutcomes(owner, { runId: 'fixture-empty' });
    expect(outcomes.find(row => row.kind === 'B')).toMatchObject({ outcome: 'inapplicable' });
    expect(await rows('B')).toEqual([]);
    const firstMarks = await storedApplicability(owner, contract);
    expect(firstMarks.find(row => row.kind === 'X')).toMatchObject({ state: 'inapplicable' });
    expect(firstMarks.find(row => row.kind === 'B')).toMatchObject({ state: 'inapplicable', ancestor: 'X' });
    expect(firstMarks.find(row => row.kind === 'Other')).toMatchObject({ state: 'empty' });

    f.advance();
    const second = await run(['X', 'B'], 'fixture-present', { pluginAgent });
    expect(second).toMatchObject({ ok: true, state: 'succeeded' });
    expect(await rows('B')).toEqual([expect.objectContaining({ text: 'dependent turn ran' })]);
    const secondMarks = await storedApplicability(owner, contract);
    expect(secondMarks.find(row => row.kind === 'X')).toMatchObject({ state: 'applicable' });
    expect(secondMarks.find(row => row.kind === 'B')).toMatchObject({ state: 'applicable', contested: false });
    const [marks = [], sources = []] = await owner.run(tx => readKindsAssertions(tx, [
      { sort: 'vertex', kind: 'system.kind-applicability', fields: ['state'] },
      { sort: 'vertex', kind: 'plugin', fields: ['label'] },
    ], { contract }));
    const profile = sources.find(row => row.values.label === 'profile-markers')!;
    expect(marks.flatMap(mark => mark.assertions).filter(row => row.source === profile.uid && row.property === 'state')
      .map(row => row.operation)).toEqual(expect.arrayContaining(['assert', 'retract']));

    const scoped = await run('X', 'fixture-subset', { paths: ['absent/'] });
    expect(scoped).toMatchObject({ ok: true, state: 'succeeded' });
    const scopedOutcome = (await readProducerOutcomes(owner, { runId: 'fixture-subset' })).find(row => row.kind === 'X');
    expect(scopedOutcome).toMatchObject({ outcome: 'empty' });
    expect((await storedApplicability(owner, contract)).find(row => row.kind === 'X'))
      .toMatchObject({ state: 'applicable' });
    const full = await run('X', 'fixture-full-again');
    expect(full).toMatchObject({ ok: true, state: 'succeeded' });
    const fullOutcome = (await readProducerOutcomes(owner, { runId: 'fixture-full-again' })).find(row => row.kind === 'X');
    expect(fullOutcome).toMatchObject({ outcome: 'unchanged', generation: scopedOutcome!.generation + 1 });
    expect((await readProgress(owner, 'fixture-full-again')).some(event =>
      event.kind === 'unit-started' && event.unitId === 'plugin-turns/scenarios:X')).toBe(true);
    expect(await rows('X')).toEqual([expect.objectContaining({ text: 'authored X' })]);
  } finally { await owner.close(); }
}, 60_000);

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
