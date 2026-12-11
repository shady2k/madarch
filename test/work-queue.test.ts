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
import { readKindsAssertions } from '../src/graph/records.js';
import { acquireGraphWriteLock, publishGraphDrafts } from '../src/graph/write.js';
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
        statuses: [waiting, working, done, archived]
        satisfies: [done, archived]
        queue: { ready: waiting, claimed: working }
        transitions:
          - { from: waiting, to: working }
          - { from: waiting, to: done }
          - { from: working, to: waiting }
          - { from: working, to: done }
          - { from: done, to: archived }
  feature: *work
  reservation:
    source: graph
    origin: person
    fields: [{ name: title, type: text, producers: [person] }]
  exception:
    source: graph
    origin: person
    fields: [{ name: reason, type: text, producers: [person] }]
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
  - name: reserved-root
    from: [reservation]
    to: [task, feature]
    behaviour: reservation-root
    labels: { en: { out: reserved-root, in: reserved-root }, ru: { out: связь, in: связь } }
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  - name: reserved-holder
    from: [reservation]
    to: [person]
    labels: { en: { out: reserved-holder, in: reserved-holder }, ru: { out: связь, in: связь } }
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  - name: reserved-member
    from: [reservation]
    to: [task, feature]
    labels: { en: { out: reserved-member, in: reserved-member }, ru: { out: связь, in: связь } }
    cardinality: { from: { min: 0, max: null }, to: { min: 0, max: null } }
  - name: exception-task
    from: [exception]
    to: [task, feature]
    labels: { en: { out: exception-task, in: exception-task }, ru: { out: связь, in: связь } }
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  - name: exception-author
    from: [exception]
    to: [person]
    labels: { en: { out: exception-author, in: exception-author }, ru: { out: связь, in: связь } }
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
  - name: executor
    from: [task, feature]
    to: [person]
    labels: { en: { out: executor, in: executor }, ru: { out: связь, in: связь } }
    cardinality: { from: { min: 0, max: 1 }, to: { min: 0, max: null } }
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
  subtree-hold:
    kind: reservation
    fields: {}
    edges:
      root: {kind: reserved-root, direction: from}
      holder: {kind: reserved-holder, direction: from}
      member: {kind: reserved-member, direction: from}
  priority-waiver:
    kind: exception
    fields: {justification: reason}
    edges:
      task: {kind: exception-task, direction: from}
      author: {kind: exception-author, direction: from}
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
  const anotherPerson = async (name: string) => {
    const uid = newUid();
    await owner.transaction('write', async tx => {
      const system = await startupBinding(tx, contract, 'fixture-person-installer');
      await publishGraphDrafts(tx, system.contract, {
        vertices: [{ kind: 'person', uid, key: {}, values: { installation: name }, producer: 'fixture-person-installer', producerVersion: '1' }],
        removals: [],
      });
    });
    return registerGraphPrincipal(owner, {
      producer: `person:${uid}`, version: '1', uid, kind: 'person', sourceUid: uid, principalUid: uid, scope: 'fixture',
    });
  };
  const edges = { 'reserved-root': [], 'reserved-holder': [], 'reserved-member': [] };
  const productOwner = bindGraphProducer(owner, contract, {
    principal: await anotherPerson('Owner grant fixture'), vertices: { task: ['status'], feature: ['status'], reservation: [], exception: ['reason'] },
    edges: { ...edges, 'exception-task': [], 'exception-author': [] }, actions: ['assert', 'retract-own', 'override-work-order'],
  });
  const taskPrincipal = await anotherPerson('Task-only fixture');
  const taskSlots = { task: ['status'], reservation: [] };
  const limitedPerson = bindGraphProducer(owner, contract, { principal: taskPrincipal, vertices: taskSlots, edges });
  const incompleteGrant = bindGraphProducer(owner, contract, {
    principal: taskPrincipal, vertices: taskSlots, edges: { 'reserved-root': [], 'reserved-holder': [] },
  });
  const call = (action: 'create' | 'read' | 'edit', kind: string, args: Parameters<typeof authoredEntity>[6]) =>
    owner.transaction(action === 'read' ? 'snapshot' : 'write', tx => authoredEntity(tx, manifest, 'fixture', actor, action, kind, args));
  const create = async (title: string, priority = 'p3', position = 0, kind = 'task') => ({
    kind, key: {}, uid: (await call('create', kind, { values: { title, status: 'waiting', priority, queue_position: position } })).entity!.uid,
  });
  const relation = (kind: 'parent' | 'blocks' | 'executor', from: Awaited<ReturnType<typeof create>>, to: Awaited<ReturnType<typeof create>>, remove = false) => {
    const edge = { kind, from, to, producer: actor.producer, producerVersion: actor.version };
    return owner.transaction('write', async tx => {
      await activateGraphProducer(tx, contract, actor);
      await publishGraphDrafts(tx, contract, {
        vertices: [], removals: [], ...(remove ? { edgeRemovals: [edge] } : { edges: [edge] }),
      });
    });
  };
  return { owner, actor, productOwner, limitedPerson, incompleteGrant, create, link: relation, call };
}

for (const target of ['same root', 'descendant']) test(`concurrent claims of the root and ${target} have one winner`, async () => {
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
      claimWork(concurrent, manifest, actor, target === 'same root' ? root.uid : child.uid),
    ]);
    expect(new Set(pids).size).toBe(2);
    const winners = results.filter(result => result.status === 'fulfilled');
    const refusals = results.filter(result => result.status === 'rejected');
    expect(winners).toHaveLength(1);
    expect(refusals).toHaveLength(1);
    expect(refusals[0]!.reason.message).toContain('reserved');
    const claim = winners[0]!.value;
    const held = claim.members.includes(root.uid) ? [root, child, leaf] : [child, leaf];
    expect(new Set(claim.members)).toEqual(new Set(held.map(item => item.uid)));
    expect(await readyWork(owner, manifest)).toEqual([]);
    for (const { uid } of held) {
      expect((await call('read', 'task', { uid })).entity?.values['status']).toBe('working');
    }

    await expect(releaseWork(owner, manifest, limitedPerson, claim.reservationId)).rejects.toThrow('no active reservation');
    await call('edit', 'task', { uid: leaf.uid, values: { status: 'done' } });
    expect(await releaseWork(owner, manifest, actor, claim.reservationId)).toEqual(claim.members);
    expect((await readyWork(owner, manifest)).map(item => item.uid)).toEqual([root.uid, child.uid].sort());
    expect((await call('read', 'task', { uid: leaf.uid })).entity?.values['status']).toBe('done');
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
    await call('edit', 'task', { uid: first.uid, values: { status: 'done' } });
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
    await expect(owner.transaction('write', async tx => {
      const contract = graphContractOf(manifest);
      await activateGraphProducer(tx, contract, actor);
      await publishGraphDrafts(tx, contract, {
        vertices: [{ kind: 'exception', key: {}, uid: newUid(), values: { reason: 'Fabricated exception' },
          producer: actor.producer, producerVersion: actor.version }],
        removals: [],
      });
    })).rejects.toThrow('exception');
    await expect(claimWork(owner, manifest, actor, low.uid)).rejects.toThrow(high.uid);
    await expect(claimWork(owner, manifest, actor, low.uid, { overrideReason: 'Emergency' })).rejects.toThrow('override-work-order');
    await expect(claimWork(owner, manifest, productOwner, low.uid, { overrideReason: ' ' })).rejects.toThrow('reason');
    await link('blocks', high, otherLow);
    await expect(claimWork(owner, manifest, productOwner, otherLow.uid, { overrideReason: 'Emergency' })).rejects.toThrow('blocked');
    const claim = await claimWork(owner, manifest, productOwner, low.uid, { overrideReason: 'Emergency' });
    expect(claim.override).toEqual({ holder: productOwner.principalUid, root: low.uid, reason: 'Emergency' });
    await releaseWork(owner, manifest, productOwner, claim.reservationId);
    const [exceptions, tasks, authors, roots] = await owner.transaction('snapshot', tx => readKindsAssertions(tx, [
      { sort: 'vertex', kind: 'exception', fields: ['reason'] },
      { sort: 'edge', kind: 'exception-task', fields: [] },
      { sort: 'edge', kind: 'exception-author', fields: [] },
      { sort: 'edge', kind: 'reserved-root', fields: [] },
    ], { contract: graphContractOf(manifest), currentStatement: true, currentValues: true }));
    expect(exceptions!.map(row => row.values['reason'])).toEqual(['Emergency']);
    expect(tasks!).toHaveLength(1);
    expect(authors!).toHaveLength(1);
    expect(tasks![0]!.from).toBe(exceptions![0]!.id);
    expect(authors![0]!.from).toBe(exceptions![0]!.id);
    expect(roots!).toEqual([]);
  } finally {
    await owner.close();
  }
});

test('an ineligible urgent feature does not obstruct eligible work', async () => {
  const { owner, limitedPerson, create } = await fixture();
  try {
    const high = await create('High feature', 'p1', 0, 'feature');
    const low = await create('Low task');
    const tally = countStatements(owner);
    expect(await readyWork(owner, manifest)).toHaveLength(2);
    expect(tally.statements).toBe(3);
    await expect(claimWork(owner, manifest, limitedPerson, high.uid)).rejects.toThrow('cannot claim');
    const claim = await claimWork(owner, manifest, limitedPerson, low.uid);
    expect(claim.members).toEqual([low.uid]);
  } finally {
    await owner.close();
  }
});

test('a graph write refusal rolls back both the reservation and its status change', async () => {
  const { owner, actor, incompleteGrant, create } = await fixture();
  try {
    const task = await create('Task to be claimed');
    await expect(claimWork(owner, manifest, incompleteGrant, task.uid)).rejects.toThrow('reserved-member');
    expect((await readyWork(owner, manifest)).map(item => item.uid)).toEqual([task.uid]);
    const claim = await claimWork(owner, manifest, actor, task.uid);
    expect(await releaseWork(owner, manifest, actor, claim.reservationId)).toEqual([task.uid]);
  } finally {
    await owner.close();
  }
});

test('a fitting hidden urgent item blocks a lower claim without exposing its UID', async () => {
  const { owner, actor, create } = await fixture();
  try {
    const high = await create('Hidden work', 'p1');
    const low = await create('Visible work');
    const policy = { visible: ({ uid }: { uid: string }) => uid !== high.uid };
    expect((await readyWork(owner, manifest, policy)).map(item => item.uid)).toEqual([low.uid]);
    await expect(claimWork(owner, manifest, actor, low.uid, { policy })).rejects.toThrow(
      new RegExp(`^(?!.*${high.uid}).*undisclosed higher-priority work is ready`, 'u'));
  } finally {
    await owner.close();
  }
});

test('the active feature cap is per responsible person', async () => {
  const { owner, actor, productOwner, create, link } = await fixture();
  try {
    expect(actor.principalUid).not.toBe(productOwner.principalUid);
    const high = await create('High feature', 'p1', 0, 'feature');
    const low = await create('Low feature', 'p3', 0, 'feature');
    const third = await create('Third feature', 'p1', 2, 'feature');
    const task = await create('Child');
    await link('parent', task, low);
    const first = await claimWork(owner, manifest, actor, task.uid, {
      policy: { fits: ({ uid }) => uid !== high.uid && uid !== third.uid, maxActiveFeatures: 1 },
    });
    await expect(claimWork(owner, manifest, actor, high.uid, { policy: { maxActiveFeatures: 1 } }))
      .rejects.toThrow('active feature cap');
    const another = await claimWork(owner, manifest, productOwner, third.uid, { policy: { maxActiveFeatures: 1 } });
    await releaseWork(owner, manifest, productOwner, another.reservationId);
    await releaseWork(owner, manifest, actor, first.reservationId);
    expect((await readyWork(owner, manifest))[0]?.uid).toBe(high.uid);
  } finally {
    await owner.close();
  }
});

test('a boosted feature boosts its descendants and their blockers until the link is removed', async () => {
  const { owner, actor, create, link, call } = await fixture();
  try {
    const urgent = await create('Urgent feature', 'p1', 0, 'feature');
    const feature = await create('Normal feature', 'p3', 0, 'feature');
    const leaf = await create('Descendant with a higher personal level', 'p1');
    const blocker = await create('Prerequisite');
    await link('parent', leaf, feature);
    expect((await readyWork(owner, manifest)).find(item => item.uid === leaf.uid)?.effectivePriority).toBe('p3');
    await link('blocks', feature, urgent);
    await link('blocks', blocker, leaf);
    expect((await readyWork(owner, manifest)).find(item => item.uid === blocker.uid)?.effectivePriority).toBe('p1');
    await link('blocks', feature, urgent, true);
    expect((await readyWork(owner, manifest)).find(item => item.uid === blocker.uid)?.effectivePriority).toBe('p3');

    await link('blocks', feature, urgent);
    await call('edit', 'feature', { uid: urgent.uid, values: { status: 'done' } });
    expect((await readyWork(owner, manifest)).find(item => item.uid === blocker.uid)?.effectivePriority).toBe('p3');

    const newUrgent = await create('Another urgent feature', 'p1', 0, 'feature');
    await link('blocks', feature, newUrgent);
    const claim = await claimWork(owner, manifest, actor, blocker.uid);
    await call('edit', 'task', { uid: blocker.uid, values: { status: 'done' } });
    await call('edit', 'task', { uid: blocker.uid, values: { status: 'archived' } });
    await releaseWork(owner, manifest, actor, claim.reservationId);
    expect((await readyWork(owner, manifest)).find(item => item.uid === leaf.uid)?.effectivePriority).toBe('p1');
  } finally {
    await owner.close();
  }
});

test('equal levels permit both claims and the link validator refuses overlapping roots', async () => {
  const { owner, actor, productOwner, create, link } = await fixture();
  try {
    const first = await create('First displayed', 'p3', 1);
    const second = await create('Second displayed', 'p3', 2);
    const [later, earlier] = await Promise.all([
      claimWork(owner, manifest, actor, second.uid),
      claimWork(owner, manifest, productOwner, first.uid),
    ]);
    await expect(link('parent', second, first)).rejects.toThrow('active reservations would overlap');

    const executor = { kind: 'person', key: {}, uid: productOwner.principalUid };
    const newExecutor = { kind: 'person', key: {}, uid: actor.principalUid };
    await link('executor', second, executor);
    await link('executor', second, executor, true);
    await link('executor', second, newExecutor);
    await expect(releaseWork(owner, manifest, productOwner, later.reservationId)).rejects.toThrow('no active reservation');
    await expect(claimWork(owner, manifest, productOwner, second.uid)).rejects.toThrow('already reserved');
    await releaseWork(owner, manifest, productOwner, earlier.reservationId);
    await link('parent', second, first);
    await expect(claimWork(owner, manifest, productOwner, first.uid)).rejects.toThrow('already reserved');
    await releaseWork(owner, manifest, actor, later.reservationId);
    expect((await readyWork(owner, manifest)).map(item => item.uid)).toEqual([first.uid, second.uid]);
  } finally {
    await owner.close();
  }
});

for (const change of ['prerequisite', 'priority']) test(`a waiting claim rechecks the ${change} after the writer lock`, async () => {
  const { owner, actor, create } = await fixture();
  const gate = Promise.withResolvers<void>();
  try {
    const low = await create('Pending claim', 'p3', 1);
    const prerequisite = await create('Competing work', 'p3', 2);
    const locked = Promise.withResolvers<number>();
    const started = Promise.withResolvers<number>();
    const write = owner.transaction('write', async tx => {
      await acquireGraphWriteLock(tx);
      locked.resolve((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid);
      await gate.promise;
      const contract = graphContractOf(manifest);
      await activateGraphProducer(tx, contract, actor);
      await publishGraphDrafts(tx, contract, {
        removals: [],
        vertices: change === 'priority' ? [{ ...prerequisite, values: { priority: 'p1' }, selectedFields: ['priority'],
          producer: actor.producer, producerVersion: actor.version }] : [],
        edges: change === 'prerequisite' ? [{ kind: 'blocks', from: prerequisite, to: low, producer: actor.producer, producerVersion: actor.version }] : [],
      });
    });
    const writerPid = await locked.promise;
    const connection: DatabaseOwner = {
      ...owner,
      transaction: (kind, work, options) => owner.transaction(kind, async tx => {
        started.resolve((await tx.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid);
        return work(tx);
      }, options),
    };
    const pending = claimWork(connection, manifest, actor, low.uid)
      .then(() => undefined, (error: unknown) => error);
    const claimantPid = await Promise.race([started.promise, pending]);
    expect(typeof claimantPid).toBe('number');
    expect(claimantPid).not.toBe(writerPid);
    gate.resolve();
    const [refusal] = await Promise.all([pending, write]);
    expect(refusal).toBeInstanceOf(Error);
    expect((refusal as Error).message).toContain(prerequisite.uid);
    const expected = change === 'prerequisite' ? [prerequisite.uid] : [prerequisite.uid, low.uid];
    expect((await readyWork(owner, manifest)).map(item => item.uid)).toEqual(expected);
  } finally {
    gate.resolve();
    await owner.close();
  }
});
