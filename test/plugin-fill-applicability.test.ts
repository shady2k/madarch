import { publishedFixtureApplicability, publishFixtureCatalogue } from './fill-publication-fixture.js';
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, stringify } from 'yaml';
import { closureOf } from '../src/plugin/closure.js';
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
    const firstMarks = await storedApplicability(owner, contract, await publishedFixtureApplicability(owner));
    expect(firstMarks.find(row => row.kind === 'X')).toMatchObject({ state: 'inapplicable' });
    expect(firstMarks.find(row => row.kind === 'B')).toMatchObject({ state: 'inapplicable', ancestor: 'X' });
    expect(firstMarks.find(row => row.kind === 'Other')).toMatchObject({ state: 'empty' });

    f.advance();
    const second = await run(['X', 'B'], 'fixture-present', { pluginAgent });
    expect(second).toMatchObject({ ok: true, state: 'succeeded' });
    expect(await rows('B')).toEqual([expect.objectContaining({ text: 'dependent turn ran' })]);
    const secondMarks = await storedApplicability(owner, contract, await publishedFixtureApplicability(owner));
    expect(secondMarks.find(row => row.kind === 'X')).toMatchObject({ state: 'applicable' });
    expect(secondMarks.find(row => row.kind === 'B')).toMatchObject({ state: 'applicable', contested: false });
    const [marks = [], sources = []] = await owner.run(tx => readKindsAssertions(tx, [
      { sort: 'vertex', kind: 'system.kind-applicability', fields: ['state'] },
      { sort: 'vertex', kind: 'plugin', fields: ['label'] },
    ], { contract }));
    const cascade = sources.find(row => row.values.label === 'system:applicability-cascade')!;
    const history = marks.flatMap(mark => mark.assertions).filter(row => row.source === cascade.uid && row.property === 'state');
    expect(history.map(row => [row.operation,row.value])).toEqual([['assert','inapplicable']]);

    const scoped = await run('X', 'fixture-subset', { paths: ['absent/'] });
    expect(scoped).toMatchObject({ ok: true, state: 'succeeded' });
    const scopedOutcome = (await readProducerOutcomes(owner, { runId: 'fixture-subset' })).find(row => row.kind === 'X');
    expect(scopedOutcome).toMatchObject({ outcome: 'empty' });
    expect((await storedApplicability(owner, contract, await publishedFixtureApplicability(owner))).find(row => row.kind === 'X'))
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

for (const disabled of [true, false]) test(`a pinned fill reconsiders a kind after its producer is ${disabled ? 'disabled' : 'relocked'}`, async () => {
  const f = fixture('applicability');
  const {owner, run, rows, contract} = await open(f);
  const pluginAgent: PluginAgentOptions = {
    adapter: {id:'local-fixture',command:process.execPath,args:[]},
    connect: async () => { throw new Error(`${import.meta.path}:1: the fixture plugin must use its local extractor`); },
  };
  const readMarks = async () => {
    const snapshot = await publishedFixtureApplicability(owner);
    return storedApplicability(owner, contract, snapshot);
  };
  const absence = {kind:'B',state:'inapplicable',ancestor:'X'};
  try {
    expect(await run(['X','B'], 'before-change', {pluginAgent})).toMatchObject({ok:true,state:'succeeded'});
    expect(await rows('B')).toEqual([]);
    expect(await readMarks()).toEqual(expect.arrayContaining([expect.objectContaining(absence)]));
    const before = await owner.run(tx => readKindsAssertions(tx, [{sort:'vertex',kind:'plugin',fields:['label']}], {contract}));
    const lockPath = join(f.product, 'madarch/plugins.lock');
    const lock = parse(readFileSync(lockPath, 'utf8')) as {plugins: {id:string; closure:string}[]};
    if (disabled) {
      const catalogPath = join(f.product, 'madarch/catalog.yaml');
      const catalog = parse(readFileSync(catalogPath, 'utf8')) as {plugins: {id:string}[]};
      catalog.plugins = catalog.plugins.filter(plugin => plugin.id !== 'scenarios');
      lock.plugins = lock.plugins.filter(plugin => plugin.id !== 'scenarios');
      writeFileSync(catalogPath, stringify(catalog));
      const kindPath = join(f.product, 'madarch/kinds/fixture/fixture/X.yaml');
      const kind = parse(readFileSync(kindPath, 'utf8')) as {fields: {producers?: string[]}[]};
      for (const field of kind.fields) field.producers = ['person'];
      writeFileSync(kindPath, stringify(kind));
    } else {
      const producer = join(f.product, 'plugins/scenarios');
      appendFileSync(join(producer, 'main.js'), '\n// Updated producer closure.\n');
      lock.plugins.find(plugin => plugin.id === 'scenarios')!.closure = closureOf(producer).hash;
    }
    writeFileSync(lockPath, stringify(lock));
    f.releaseHashes.splice(0, f.releaseHashes.length, ...lock.plugins.map(entry => entry.closure));
    expect(await readMarks()).toEqual(expect.arrayContaining([expect.objectContaining(absence)]));
    execFileSync('git', ['-C', f.product, 'add', '-A']);
    execFileSync('git', ['-C', f.product, '-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', 'commit', '-qm', 'update producer']);
    expect(await readMarks()).toEqual(expect.arrayContaining([expect.objectContaining(absence)]));
    await publishFixtureCatalogue(owner, f.product);
    expect((await readMarks()).find(mark => mark.kind === 'B')).toBeUndefined();

    expect(await run('B', 'after-change', {pluginAgent})).toMatchObject({ok:true,state:'succeeded'});
    expect(await rows('B')).toEqual([expect.objectContaining({text:'dependent turn ran'})]);
    expect((await readProgress(owner, 'after-change')).some(event =>
      event.kind === 'unit-started' && event.unitId === 'plugin-turns/probe-agent:B')).toBe(true);
    const after = await owner.run(tx => readKindsAssertions(tx, [{sort:'vertex',kind:'plugin',fields:['label']}], {contract}));
    expect(after[0]!.find(row => row.values.label === 'scenarios')?.uid)
      .toBe(before[0]!.find(row => row.values.label === 'scenarios')?.uid);
  } finally { await owner.close(); }
}, 60_000);
