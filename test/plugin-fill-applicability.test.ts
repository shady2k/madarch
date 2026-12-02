import { expect, test } from 'bun:test';
import { storedApplicability } from '../src/graph/applicability.js';
import { readProgress } from '../src/graph/fill-orchestration.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { readKindsAssertions } from '../src/graph/records.js';
import type { PluginAgentOptions } from '../src/plugin/agent.js';
import { fixture, open } from './plugin-fill-scenario-fixture.js';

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
