import { committedApplicabilitySnapshot } from '../src/product/manifest/fill-config.js';
import { expect, test } from 'bun:test';
import { storedApplicability } from '../src/graph/applicability.js';
import { readProducerOutcomes } from '../src/graph/producer-outcomes.js';
import { fillPlanView } from '../src/knowledge/fill-plan.js';
import type { PluginAgentOptions } from '../src/plugin/agent.js';
import { readKinds } from '../src/product/manifest/kinds.js';
import { fixture, open } from './plugin-fill-scenario-fixture.js';

test('the partition join keeps partial upstream coverage even when its visible leaf completes empty', async () => {
  const f = fixture('incomplete-partition');
  const { owner, run, contract } = await open(f);
  try {
    const incomplete = await run('Partitioned', 'partial-enumeration');
    expect(incomplete).toMatchObject({ ok: true, state: 'succeeded' });
    const outcomes = await readProducerOutcomes(owner, { runId: 'partial-enumeration' });
    expect(outcomes.find(row => row.kind === 'code.file')).toMatchObject({ outcome: 'completed', end: 'partial' });
    expect(outcomes.find(row => row.unitId.startsWith('plugin-turns/scenarios:Partitioned#')))
      .toMatchObject({ outcome: 'empty', produced: 0, end: 'complete' });
    expect(outcomes.find(row => row.unitId === 'plugin-turns/scenarios:Partitioned'))
      .toMatchObject({ outcome: 'empty', produced: 0, end: 'partial' });
    expect((await storedApplicability(owner, contract, (await committedApplicabilitySnapshot(f.product))!)).find(row => row.kind === 'Partitioned')).toBeUndefined();

    f.advance();
    const complete = await run('Partitioned', 'complete-enumeration');
    expect(complete).toMatchObject({ ok: true, state: 'succeeded' });
    expect((await storedApplicability(owner, contract, (await committedApplicabilitySnapshot(f.product))!)).find(row => row.kind === 'Partitioned'))
      .toMatchObject({ state: 'inapplicable' });
  } finally { await owner.close(); }
}, 60_000);

test('the server plan keeps agent work conditional when the profile can refresh its unselected prerequisite', async () => {
  const f = fixture('profile-applicability');
  const { owner, run, rows, contract } = await open(f);
  const pluginAgent: PluginAgentOptions = {
    adapter: { id: 'local-fixture', command: process.execPath, args: [] },
    connect: async () => { throw new Error(`${import.meta.path}:1: the fixture plugin must use its local extractor`); },
  };
  try {
    expect(await run('B', 'fixture-no-marker', { pluginAgent })).toMatchObject({ ok: true, state: 'succeeded' });
    const marks = await storedApplicability(owner, contract, (await committedApplicabilitySnapshot(f.product))!);
    expect(marks.find(row => row.kind === 'B')).toMatchObject({ state: 'inapplicable', ancestor: 'Y' });
    f.advance();
    const declarations = readKinds(f.product);
    if (!declarations.present) throw new Error(`${f.product}/madarch/catalog.yaml:1: fixture catalogue missing`);
    const { manifest } = declarations;
    const selected = ['X', 'B'];
    const plan = fillPlanView(manifest, f.product, selected, selected, [], false, marks);
    expect(plan.units).toEqual(expect.arrayContaining([{ plugin: 'scenarios', kind: 'X' }, { plugin: 'probe-agent', kind: 'B' }]));
    expect(plan.units.some(unit => unit.kind === 'Y')).toBe(false);
    expect(plan.skipped.find(skip => skip.kind === 'B')).toMatchObject({ conditional: true });
    expect(plan.needsAgent).toEqual([{ kind: 'B', fields: ['id', 'text'] }]);
    const profileOnly = fillPlanView(manifest, f.product, ['B'], ['B'], [], false, marks);
    expect(profileOnly.units).toEqual([{ plugin: 'probe-agent', kind: 'B' }]);
    expect(profileOnly.skipped).toEqual([expect.objectContaining({ kind: 'B', conditional: true })]);
    expect(await run(selected, 'fixture-marker-present', { pluginAgent })).toMatchObject({ ok: true, state: 'succeeded' });
    expect(await rows('B')).toEqual([expect.objectContaining({ text: 'dependent turn ran' })]);
  } finally { await owner.close(); }
}, 60_000);
