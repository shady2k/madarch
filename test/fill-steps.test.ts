import { expect, test } from 'bun:test';
import { projectFillSteps, runnableSteps } from '../src/knowledge/fill-steps.js';

const step = (id: string, after: string[] = []) => ({
  stage: 'test-stage', id, after, plugin: 'fixture', kind: id,
});

test('projects stable identities and a visible wait, independent of plan iteration order', () => {
  const plan = [step('a'), step('b', ['a'])];
  const steps = projectFillSteps(plan, 3);
  expect(projectFillSteps([...plan].reverse(), 3)).toEqual(steps);
  expect(steps).toEqual([
    expect.objectContaining({ kind: 'a', state: 'pending', attempt: 0, attemptLimit: 3, outcome: null, reuse: null }),
    expect.objectContaining({ kind: 'b', state: 'waiting', dependsOn: [steps[0]!.stepKey], wait: { reason: expect.any(String) } }),
  ]);
});

test('runnable counts roots and preserves admitted order when a check is added', () => {
  const plan = [step('b'), step('c', ['b'])];
  const preview = projectFillSteps(plan, 2);
  expect(runnableSteps(preview)).toBe(1);
  const withCheck = projectFillSteps([step('a'), ...plan], 2, undefined, false, undefined, plan);
  expect(withCheck.find(view => view.kind === 'b')?.order).toBe(preview[0]?.order);
  expect(withCheck.find(view => view.kind === 'c')?.order).toBe(preview[1]?.order);
  expect(withCheck.find(view => view.kind === 'a')?.order).toBe(2);
  expect(runnableSteps(withCheck)).toBe(2);
  const later = projectFillSteps([step('0'), step('a'), ...plan], 2, undefined, false, undefined, plan, [step('a'), step('0')]);
  expect(later.find(view => view.kind === 'a')?.order).toBe(2);
  expect(later.find(view => view.kind === '0')?.order).toBe(3);
});

test('a terminal run settles steps that were waiting when it ended', () => {
  const plan = [step('a'), step('b', ['a'])];
  const steps = projectFillSteps(plan, 2);
  const stopped = projectFillSteps(plan, 2, new Map(steps.map(view => [view.stepKey, view])), true);
  expect(stopped.every(view => view.state === 'settled' && view.wait === null)).toBe(true);
});

test('an added check names every triggering step in the public key space', () => {
  const steps = projectFillSteps([step('a'), { ...step('check', ['a']), addedCheck: { reason: 'A producer changed.', by: ['a'] } }], 2);
  expect(steps[1]?.addedCheck).toEqual({ reason: 'A producer changed.', bySteps: [steps[0]!.stepKey] });
});

test('refuses duplicate step identities, missing dependencies, and dependency cycles', () => {
  expect(() => projectFillSteps([step('a'), step('a')], 1)).toThrow('Duplicate fill step');
  expect(() => projectFillSteps([step('a', ['b'])], 1)).toThrow('Unknown fill step dependency');
  expect(() => projectFillSteps([step('a', ['b']), step('b', ['a'])], 1)).toThrow('Fill step dependency cycle');
});

test('retirement requires the last active source to withdraw and retains the run journal', async () => {
  const { graphContractOf } = await import('../src/fill/stages/plugin-contract.js');
  const { withManifestContract } = await import('../src/graph/manifest-contract.js');
  const { executeGraphql } = await import('../src/graph/graphql-execute.js');
  const { parseKinds } = await import('../src/product/manifest/kinds.js');
  const { readRunStepHistory } = await import('../src/graph/fill-orchestration.js');
  const { advanceRun, createRun, readUnitGraphUidIn } = await import('../src/graph/fill-state.js');
  const { createUnit } = await import('./fill-unit-fixture.js');
  const { bindWriteCapability, publishGraphDrafts } = await import('../src/graph/write.js');
  const { createTestDatabaseOwner } = await import('./test-database.js');
  const { bindTestWriteCapability, TEST_SOURCE_UID } = await import('./write-capability-fixture.js');
  const kind = 'fixture.item';
  const manifest = parseKinds(`language: en
kinds:
  fixture.item:
    source: graph
    key: [name]
    fields:
      - {name: name, type: text, producers: [fixture]}
      - {name: text, type: text, producers: [fixture]}`, 'fixture.yaml', import.meta.dir);
  expect(manifest.findings).toEqual([]);
  const graph = withManifestContract(graphContractOf(manifest));
  const owner = await createTestDatabaseOwner({ graphContract: graph, authenticated: false });
  const otherSource = '019a0000-0000-7000-8000-000000000004';
  const item = { kind, key: { name: 'shared' }, producer: 'fixture', producerVersion: '1' };
  const at = Date.now();
  try {
    const units = new Map<string, string>();
    for (const [runId, unitId] of [['first-withdrawal', 'first'], ['last-withdrawal', 'second']] as const) {
      await createRun(owner, { runId, product: 'fixture', at });
      await advanceRun(owner, { runId, event: { type: 'plan', at: at + 1, configuration: 'fixture' } });
      await createUnit(owner, { unitId, product: 'fixture', runId, stageId: 'test', scopeKey: unitId, inputsDigest: 'fixture', retries: 0, at: at + 2 });
      units.set(unitId, (await owner.transaction('snapshot', tx => readUnitGraphUidIn(tx, unitId, 1)))!);
    }
    const publish = (unitId: string, source: string, action: 'create' | 'update' | 'retire') => owner.transaction('write', async tx => {
      const binding = await bindTestWriteCapability(tx, graph, source);
      bindWriteCapability(tx, { ...binding, unitUid: units.get(unitId) });
      return publishGraphDrafts(tx, graph, {
        vertices: action === 'retire' ? [] : [{ ...item, values: { text: action } }],
        removals: action === 'retire' ? [item] : [],
        edges: [{
          kind: 'system.operation-unit', from: { kind: 'system.operation', uid: binding.operationUid, key: {} },
          to: { kind: 'system.unit', uid: units.get(unitId)!, key: {} }, producer: 'fixture', producerVersion: '1',
        }],
      });
    });
    await publish('first', TEST_SOURCE_UID, 'create');
    await publish('first', TEST_SOURCE_UID, 'update');
    const created = (await readRunStepHistory(owner, 'first-withdrawal')).changes[0]!;
    await publish('second', otherSource, 'update');
    await publish('first', TEST_SOURCE_UID, 'retire');
    const { changes: before } = await readRunStepHistory(owner, 'first-withdrawal');
    expect(before.map(change => change.type)).toEqual(['created', 'updated']);
    const query = 'query ($id: ID!, $run: String!) { entity(id: $id) { id } pageJournal(id: $id, run: $run) { selectedRun attempts { unit changes { field operation } } } }';
    const id = created.change.vertexUid;
    const read = async (run: string) => {
      const response = await executeGraphql(owner, { manifest, folder: import.meta.dir }, { query, variables: { id, run } });
      expect(response.body.errors).toBeUndefined();
      return response.body.data;
    };
    expect(await read('first-withdrawal')).toMatchObject({ entity: { id } });
    await publish('second', otherSource, 'retire');
    const retired = (await readRunStepHistory(owner, 'last-withdrawal')).changes.filter(change => change.type === 'retired');
    expect(retired).toEqual([{
      type: 'retired',
      change: { kind, vertexUid: before[0]!.change.vertexUid, journal: {
        runId: 'last-withdrawal', unitId: 'second', generation: 1, operationUid: expect.any(String), assertionUid: expect.any(String),
      } },
    }]);
    expect(await read('last-withdrawal')).toMatchObject({
      entity: null,
      pageJournal: { selectedRun: 'last-withdrawal', attempts: expect.arrayContaining([
        expect.objectContaining({ unit: 'second', changes: [{ field: '$exists', operation: 'RETRACT' }] }),
      ]) },
    });
    expect(await read('another-run')).toMatchObject({ entity: null, pageJournal: null });
  } finally { await owner.close(); }
});
