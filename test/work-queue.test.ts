import { expect, test } from 'bun:test';
import type { DatabaseOwner } from '../src/adapters/database-owner.js';
import { graphContractOf } from '../src/fill/stages/plugin-contract.js';
import { authoredEntity } from '../src/graph/authored.js';
import { publicationContractOf } from '../src/graph/publication-contract.js';
import { activateGraphProducer, bindGraphProducer, registerGraphPrincipal } from '../src/graph/producer-binding.js';
import { personBinding } from '../src/graph/system-installation.js';
import { claimWork, readyWork, releaseWork } from '../src/graph/work-queue.js';
import { startupBinding } from '../src/graph/manifest-publication.js';
import { newUid } from '../src/graph/uid.js';
import { publishGraphDrafts } from '../src/graph/write.js';
import { parseKinds } from '../src/product/manifest/kinds.js';
import { countStatements } from './sql-statements.js';
import { createTestDatabaseOwner } from './test-database.js';

const manifest = parseKinds(`
properties:
  status: { en: Status, ru: Статус, format: text }
kinds:
  task: &work
    source: graph
    origin: person
    fields:
      - { name: title, type: text, producers: [person] }
      - { name: status, type: text, producers: [person] }
      - { name: priority, type: text, producers: [person] }
      - { name: queue_position, type: integer, nullable: true, producers: [person] }
    details:
      - field: status
        statuses: [open, in_progress, closed]
        transitions:
          - { from: open, to: in_progress }
          - { from: in_progress, to: open }
          - { from: in_progress, to: closed }
  feature: *work
edges:
  - name: parent
    from: [task, feature]
    to: [task, feature]
    behaviour: hierarchy
    labels: { en: { out: parent, in: child }, ru: { out: родитель, in: дочерняя } }
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  - name: blocks
    from: [task, feature]
    to: [task, feature]
    behaviour: acyclic
    labels: { en: { out: blocks, in: blocked by }, ru: { out: блокирует, in: заблокирована } }
    cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
semantic-bindings:
  work-queue:
    kind: task
    fields: {urgency: priority, position: queue_position, state: status}
    values:
      urgency: {valueSet: priority}
    edges:
      hierarchy: {kind: parent, direction: from}
      prerequisite: {kind: blocks, direction: to}
  work-queue-group:
    kind: feature
    fields: {urgency: priority}
values:
  priority:
    labels: { en: Priority, ru: Приоритет }
    entries:
      - { value: p1, labels: { en: High, ru: Высокий }, order: 10 }
      - { value: p3, labels: { en: Low, ru: Низкий }, order: 30 }
`, '/fixture/madarch/catalog.yaml', '/fixture');

async function fixture() {
  expect(manifest.findings).toEqual([]);
  const contract = graphContractOf(manifest);
  const owner = await createTestDatabaseOwner({ graphContract: publicationContractOf(manifest), authenticated: false });
  const actor = await personBinding(owner, contract, 'Responsible');
  const productOwner = await personBinding(owner, contract, 'Product owner', { workPriorityOverride: true });
  const limitedPersonUid = newUid();
  await owner.transaction('write', async tx => {
    const system = await startupBinding(tx, contract, 'fixture-person-installer');
    await publishGraphDrafts(tx, system.contract, {
      vertices: [{ kind: 'person', uid: limitedPersonUid, key: {}, values: { installation: 'Fixture member' }, producer: 'fixture-person-installer', producerVersion: '1' }],
      removals: [],
    });
  });
  const principal = await registerGraphPrincipal(owner, {
    producer: `person:${limitedPersonUid}`, version: '1', uid: limitedPersonUid, kind: 'person', sourceUid: limitedPersonUid, principalUid: limitedPersonUid, scope: 'fixture',
  });
  const limitedPerson = bindGraphProducer(owner, contract, { principal, vertices: { task: ['status'] }, edges: {} });
  const call = (action: 'create' | 'read' | 'edit', kind: string, args: Parameters<typeof authoredEntity>[6]) =>
    owner.transaction(action === 'read' ? 'snapshot' : 'write', tx => authoredEntity(tx, manifest, 'fixture', actor, action, kind, args));
  const create = async (title: string, priority = 'p3', position = 0, kind = 'task') => ({
    kind, key: {}, uid: (await call('create', kind, { values: { title, status: 'open', priority, queue_position: position } })).entity!.uid,
  });
  const link = (kind: 'parent' | 'blocks', from: Awaited<ReturnType<typeof create>>, to: Awaited<ReturnType<typeof create>>) =>
    owner.transaction('write', async tx => {
      await activateGraphProducer(tx, contract, actor);
      await publishGraphDrafts(tx, contract, {
        vertices: [], removals: [], edges: [{ kind, from, to, producer: actor.producer, producerVersion: actor.version }],
      });
    });
  return { owner, actor, productOwner, limitedPerson, create, link, call };
}

test('a claim on two PostgreSQL connections has one winner and releases the recorded subtree', async () => {
  const { owner, actor, limitedPerson, create, link, call } = await fixture();
  try {
    const root = await create('Root');
    const child = await create('Child');
    const leaf = await create('Leaf');
    await link('parent', child, root);
    await link('parent', leaf, child);

    const pids: number[] = [];
    const entered = Promise.withResolvers<void>();
    const concurrent: DatabaseOwner = {
      ...owner,
      transaction: (kind, work, options) => owner.transaction(kind, async tx => {
        pids.push((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid);
        if (pids.length === 2) entered.resolve();
        await entered.promise;
        return work(tx);
      }, options),
    };
    const results = await Promise.allSettled([
      claimWork(concurrent, manifest, actor, root.uid),
      claimWork(concurrent, manifest, actor, root.uid),
    ]);
    expect(new Set(pids).size).toBe(2);
    const winners = results.filter(result => result.status === 'fulfilled');
    const refusals = results.filter(result => result.status === 'rejected');
    expect(winners).toHaveLength(1);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.reason.message).toContain('reserved');
    const claim = winners[0]!.value;
    expect(new Set(claim.members)).toEqual(new Set([root.uid, child.uid, leaf.uid]));
    expect(await readyWork(owner, manifest)).toEqual([]);
    for (const { uid } of [root, child, leaf]) {
      expect((await call('read', 'task', { uid })).entity?.values['status']).toBe('in_progress');
    }

    await expect(releaseWork(owner, manifest, limitedPerson, claim.reservationId)).rejects.toThrow('no active reservation');
    await call('edit', 'task', { uid: leaf.uid, values: { status: 'closed' } });
    expect(await releaseWork(owner, manifest, actor, claim.reservationId)).toEqual(claim.members);
    expect((await readyWork(owner, manifest)).map(item => item.uid)).toEqual([root.uid, child.uid].sort());
    expect((await call('read', 'task', { uid: leaf.uid })).entity?.values['status']).toBe('closed');
    const next = await claimWork(owner, manifest, actor, root.uid);
    await expect(releaseWork(owner, manifest, actor, claim.reservationId)).rejects.toThrow('no active reservation');
    expect(await readyWork(owner, manifest)).toEqual([]);
    await releaseWork(owner, manifest, actor, next.reservationId);
  } finally {
    await owner.close();
  }
});

test('a feature level overrides descendant priorities and propagates up a chain of blockers', async () => {
  const { owner, actor, create, link, call } = await fixture();
  try {
    const feature = await create('Feature', 'p1', 0, 'feature');
    const leaf = await create('Work in feature', 'p3');
    const middle = await create('Middle prerequisite');
    const first = await create('First prerequisite', 'p3', 2);
    const standalone = await create('Independent', 'p3', 1);
    await link('parent', leaf, feature);
    await link('blocks', middle, leaf);
    await link('blocks', first, middle);

    expect((await readyWork(owner, manifest)).map(({ uid, effectivePriority }) => [uid, effectivePriority]))
      .toEqual([[first.uid, 'p1'], [standalone.uid, 'p3']]);
    await expect(claimWork(owner, manifest, actor, feature.uid)).rejects.toThrow('blocked');
    const claim = await claimWork(owner, manifest, actor, first.uid);
    await call('edit', 'task', { uid: first.uid, values: { status: 'closed' } });
    await releaseWork(owner, manifest, actor, claim.reservationId);
    expect((await readyWork(owner, manifest))[0]).toMatchObject({ uid: middle.uid, effectivePriority: 'p1' });
  } finally {
    await owner.close();
  }
});

test('only the product owner can waive queue order and the reason survives release', async () => {
  const { owner, actor, productOwner, create, link } = await fixture();
  try {
    const high = await create('High', 'p1');
    const low = await create('Low');
    const otherLow = await create('Other low');
    await expect(claimWork(owner, manifest, actor, low.uid)).rejects.toThrow(high.uid);
    await expect(claimWork(owner, manifest, actor, low.uid, { overrideReason: 'Emergency' })).rejects.toThrow('override-work-order');
    await expect(claimWork(owner, manifest, productOwner, low.uid, { overrideReason: ' ' })).rejects.toThrow('reason');
    await link('blocks', high, otherLow);
    await expect(claimWork(owner, manifest, productOwner, otherLow.uid, { overrideReason: 'Emergency' })).rejects.toThrow('blocked');
    const claim = await claimWork(owner, manifest, productOwner, low.uid, { overrideReason: 'Emergency' });
    expect(claim.override).toEqual({ holder: productOwner.principalUid, root: low.uid, reason: 'Emergency' });
    await releaseWork(owner, manifest, productOwner, claim.reservationId);
    const rows = await owner.run(tx => tx.query('SELECT override_reason FROM work_reservation WHERE reservation_uid = $1', [claim.reservationId]));
    expect(rows.rows).toEqual([{ override_reason: 'Emergency' }]);
  } finally {
    await owner.close();
  }
});

test('a failed status write rolls back the whole reservation, and fitting work respects the active feature cap', async () => {
  const { owner, actor, productOwner, limitedPerson, create, link } = await fixture();
  try {
    const high = await create('High feature', 'p1', 0, 'feature');
    const low = await create('Low feature', 'p3', 0, 'feature');
    const task = await create('Child');
    await link('parent', task, low);
    await expect(claimWork(owner, manifest, limitedPerson, high.uid)).rejects.toThrow(/feature/u);
    const tally = countStatements(owner);
    const policy = { fits: ({ uid }: { uid: string }) => uid !== high.uid, maxActiveFeatures: 1 };
    expect((await readyWork(owner, manifest)).map(item => item.uid)).toContain(high.uid);
    expect(tally.statements).toBe(4);
    const first = await claimWork(owner, manifest, actor, task.uid, { policy });
    await expect(claimWork(owner, manifest, productOwner, high.uid, {
      policy: { maxActiveFeatures: 1 }, overrideReason: 'Emergency',
    })).rejects.toThrow('active feature cap');
    await releaseWork(owner, manifest, actor, first.reservationId);
    expect((await readyWork(owner, manifest))[0]?.uid).toBe(high.uid);
  } finally {
    await owner.close();
  }
});
