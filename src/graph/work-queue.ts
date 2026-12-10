/** Queue reads share a graph snapshot. Every reservation decision shares the graph writer's lock. */
import type { DatabaseOwner, OuterTransaction } from '../adapters/database-owner.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { semanticBinding } from '../knowledge/semantic-bindings.js';
import { withSpan } from '../obs/trace.js';
import { byCodePoint } from '../model/order.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import type { GraphContract, KeyValueDraft } from './contract.js';
import { activateGraphProducer, producerIdentityOf, requireProducerAction, requirePublicationBinding, type ProducerBinding } from './producer-binding.js';
import { readKindsAssertions, type AssertionRecordRequest } from './records.js';
import { isCanonicalUuid, newUid } from './uid.js';
import { acquireGraphWriteLock, publishGraphDrafts } from './write.js';

interface ReadyWork {
  readonly uid: string;
  readonly kind: string;
  readonly effectivePriority: string | null;
  readonly queuePosition: number | null;
}

interface WorkPolicy {
  /** Trusted host filter for rights and work suitability. */
  readonly fits?: (item: ReadyWork) => boolean;
  readonly maxActiveFeatures?: number;
}

interface WorkItem extends Omit<ReadyWork, 'effectivePriority'> {
  readonly id: number;
  readonly key: Record<string, KeyValueDraft>;
  readonly statusField: string | undefined;
  readonly status: unknown;
  priority: { readonly value: string | null; readonly order: number };
  featureId: number | undefined;
}

interface Reservation {
  readonly member: string;
  readonly holder: string;
}

function refusal(uid: string, reason: string): Error {
  return new Error(`${import.meta.path}:1: work ${uid}: ${reason}`);
}

function readyItem(item: WorkItem): ReadyWork {
  return { uid: item.uid, kind: item.kind, effectivePriority: item.priority.value, queuePosition: item.queuePosition };
}

function append(rows: Map<number, number[]>, id: number, value: number): void {
  const list = rows.get(id);
  if (list === undefined) rows.set(id, [value]);
  else list.push(value);
}

function queueDefinition(manifest: KindsManifest) {
  const queue = semanticBinding(manifest, 'work-queue');
  const group = semanticBinding(manifest, 'work-queue-group');
  const { urgency, position, state } = queue.fields;
  const hierarchy = queue.edges?.['hierarchy'];
  const prerequisite = queue.edges?.['prerequisite'];
  const levelSet = queue.values?.['urgency']?.['valueSet'];
  if (urgency === undefined || position === undefined || state === undefined ||
      hierarchy?.direction !== 'from' || prerequisite === undefined || group.fields['urgency'] === undefined ||
      typeof levelSet !== 'string' || manifest.values?.has(levelSet) !== true) {
    throw new Error(`${manifest.file}:${queue.line}: work-queue requires urgency, position, state, hierarchy, prerequisite, group urgency and a declared urgency value set`);
  }
  if (manifest.edges?.get(hierarchy.kind)?.behaviour !== 'hierarchy' ||
      manifest.edges.get(prerequisite.kind)?.behaviour !== 'acyclic') {
    throw new Error(`${manifest.file}:${queue.line}: work-queue links must declare hierarchy and acyclic behaviour respectively`);
  }
  return {
    queueKind: queue.kind, groupKind: group.kind, groupUrgency: group.fields['urgency'],
    urgency, position, state, hierarchy, prerequisite, levels: manifest.values.get(levelSet)!.entries,
  };
}

async function readWork(tx: OuterTransaction, contract: GraphContract, manifest: KindsManifest) {
  const definition = queueDefinition(manifest);
  const { queueKind, groupKind, groupUrgency, urgency, position, state, hierarchy, prerequisite } = definition;
  const relations = contract.edge.filter(edge => edge.name === hierarchy.kind || edge.name === prerequisite.kind);
  const kinds = new Set([queueKind, groupKind, ...relations.flatMap(edge => [...edge.from, ...edge.to])]);
  const requests: AssertionRecordRequest[] = [
    ...contract.vertex.filter(kind => kinds.has(kind.name)).map(kind => {
      const fields = new Set([kind.statusWorkflow?.field ?? state, kind.name === groupKind ? groupUrgency : urgency, position]);
      return { sort: 'vertex' as const, kind: kind.name, fields: kind.fields.filter(field => fields.has(field.name)).map(field => field.name) };
    }),
    ...relations.map(edge => ({ sort: 'edge' as const, kind: edge.name, fields: [] })),
  ];

  const records = await readKindsAssertions(tx, requests, {
    contract, currentStatement: true, currentValues: true, includeEvidence: false, selectedOnly: true,
  }, 'values');
  const reservations = (await withSpan('work.queue.reservations', {}, () => tx.query<Reservation>(`
    SELECT member_uid::text AS member, holder_uid::text AS holder
    FROM work_reservation WHERE released_at IS NULL
  `))).rows;
  const levels = new Map(definition.levels.map((entry, index) => [entry.value, entry.order ?? index]));
  const items = new Map<number, WorkItem>();
  const parents = new Map<number, number>();
  const children = new Map<number, number[]>();
  const blockers = new Map<number, number[]>();
  for (const [index, request] of requests.entries()) {
    const workflow = contract.vertex.find(kind => kind.name === request.kind)?.statusWorkflow;
    for (const row of records[index]!) {
      if (request.sort === 'edge') {
        if (request.kind === hierarchy.kind) {
          parents.set(row.from!, row.to!);
          append(children, row.to!, row.from!);
        } else {
          const [dependent, blocker] = prerequisite.direction === 'to' ? [row.to!, row.from!] : [row.from!, row.to!];
          append(blockers, dependent, blocker);
        }
        continue;
      }
      const level = row.values[request.kind === groupKind ? groupUrgency : urgency];
      const order = typeof level === 'string' ? levels.get(level) : undefined;
      const queuePosition = row.values[position];
      items.set(row.id, {
        id: row.id, uid: row.uid, key: row.key as WorkItem['key'], kind: request.kind,
        statusField: workflow?.field, status: row.values[workflow?.field ?? state],
        queuePosition: typeof queuePosition === 'number' ? queuePosition : null,
        priority: { value: order === undefined ? null : level as string, order: order ?? Infinity },
        featureId: undefined,
      });
    }
  }

  const byUid = new Map([...items.values()].map(item => [item.uid, item]));
  const reserved = new Set(reservations.map(row => row.member));
  const featurePriorities = new Map([...items.values()].filter(item => item.kind === groupKind).map(item => [item.id, item.priority]));
  for (const item of items.values()) {
    const feature = (item.kind === groupKind ? item.id : undefined) ?? [...ancestors(item.id, parents)].find(id => featurePriorities.has(id));
    if (feature !== undefined) {
      item.featureId = feature;
      item.priority = featurePriorities.get(feature)!;
    }
  }

  // Each item is reached from its highest-priority dependent first, even through several links.
  const ordered = [...items.values()].sort((a, b) => a.priority.order - b.priority.order);
  for (const item of ordered) {
    if (item.status === 'closed') continue;
    const pending = [item.id];
    for (const target of pending) {
      for (const blockerId of blockers.get(target) ?? []) {
        const blocker = items.get(blockerId);
        if (blocker === undefined || blocker.status === 'closed' || blocker.priority.order <= item.priority.order) continue;
        blocker.priority = item.priority;
        pending.push(blockerId);
      }
    }
  }
  return { items, byUid, parents, children, blockers, reserved, reservations };
}

type WorkSnapshot = Awaited<ReturnType<typeof readWork>>;

function* ancestors(id: number, parents: ReadonlyMap<number, number>): Iterable<number> {
  const seen = new Set([id]);
  for (let parent = parents.get(id); parent !== undefined && !seen.has(parent); parent = parents.get(parent)) {
    seen.add(parent);
    yield parent;
  }
}

function subtree(root: WorkItem, snapshot: WorkSnapshot): WorkItem[] {
  const ids = new Set([root.id]);
  for (const id of ids) {
    for (const child of snapshot.children.get(id) ?? []) {
      if (snapshot.items.has(child)) ids.add(child);
    }
  }
  return [...ids].map(id => snapshot.items.get(id)!).sort((a, b) => byCodePoint(a.uid, b.uid));
}

function unavailable(
  item: WorkItem, members: readonly WorkItem[], snapshot: WorkSnapshot, policy: WorkPolicy, holder?: string,
): string | undefined {
  if (members.some(member => snapshot.reserved.has(member.uid)) ||
    [...ancestors(item.id, snapshot.parents)].some(id => snapshot.reserved.has(snapshot.items.get(id)?.uid ?? ''))) {
    return 'the task or its subtree is already reserved';
  }
  const ids = new Set(members.map(member => member.id));
  for (const member of members) {
    if (member.status === 'closed' && member !== item) continue;
    if (member === item && member.statusField === undefined) return 'the kind has no work status workflow';
    if (member.statusField !== undefined && member.status !== 'open' && member.status != null) {
      return `work ${member.uid} is ${String(member.status)}`;
    }
    if (member.statusField !== undefined && policy.fits?.(readyItem(member)) === false) return 'the work does not fit';
    const blocker = snapshot.blockers.get(member.id)?.find(id =>
      (member === item || !ids.has(id)) && snapshot.items.has(id) && snapshot.items.get(id)!.status !== 'closed');
    if (blocker !== undefined) return `work ${member.uid} is blocked by ${snapshot.items.get(blocker)!.uid}`;
  }
  if (holder !== undefined && policy.maxActiveFeatures !== undefined) {
    const heldFeatures = new Set(snapshot.reservations.filter(row => row.holder === holder)
      .map(row => snapshot.byUid.get(row.member)?.featureId).filter(id => id !== undefined));
    const added = members.some(member => member.featureId !== undefined && !heldFeatures.has(member.featureId));
    for (const member of members) if (member.featureId !== undefined) heldFeatures.add(member.featureId);
    if (added && heldFeatures.size > policy.maxActiveFeatures) return 'the holder has reached the active feature cap';
  }
}

function ready(snapshot: WorkSnapshot, policy: WorkPolicy, holder?: string): WorkItem[] {
  return [...snapshot.items.values()]
    .filter(item => item.statusField !== undefined && item.status !== 'closed' && unavailable(item, subtree(item, snapshot), snapshot, policy, holder) === undefined)
    .sort((a, b) => a.priority.order - b.priority.order ||
      (a.queuePosition ?? Infinity) - (b.queuePosition ?? Infinity) || byCodePoint(a.uid, b.uid));
}

export async function readyWork(
  owner: DatabaseOwner, manifest: KindsManifest, policy: WorkPolicy & { readonly holder?: string } = {},
): Promise<ReadyWork[]> {
  return owner.transaction('snapshot', async tx => ready(await readWork(tx, graphContractOf(manifest), manifest), policy, policy.holder).map(readyItem));
}

function authenticate(tx: OuterTransaction, contract: GraphContract, actor: ProducerBinding): string {
  requirePublicationBinding(tx, contract, actor, 1);
  const principal = producerIdentityOf(actor);
  if (principal.kind !== 'person') throw refusal(principal.principalUid, 'a reservation requires a person as its holder');
  return principal.principalUid;
}

async function setStatus(tx: OuterTransaction, contract: GraphContract, actor: ProducerBinding, items: readonly WorkItem[], status: 'open' | 'in_progress') {
  const vertices = items.flatMap(item => item.statusField === undefined || item.status === 'closed' ? [] : [{
    kind: item.kind, uid: item.uid, key: item.key, values: { [item.statusField]: status }, selectedFields: [item.statusField],
    producer: actor.producer, producerVersion: actor.version,
  }]);
  await activateGraphProducer(tx, contract, actor);
  await publishGraphDrafts(tx, contract, { vertices, removals: [] });
}

export async function claimWork(
  owner: DatabaseOwner, manifest: KindsManifest, actor: ProducerBinding, uid: string,
  options: { readonly overrideReason?: string; readonly policy?: WorkPolicy } = {},
) {
  const contract = graphContractOf(manifest);
  return owner.transaction('write', async tx => {
    const holder = authenticate(tx, contract, actor);
    const reason = options.overrideReason?.trim();
    if (reason !== undefined) {
      requireProducerAction(actor, 'override-work-order');
      if (reason === '') throw refusal(uid, 'an override needs a reason');
    }
    await acquireGraphWriteLock(tx);
    const snapshot = await readWork(tx, contract, manifest);
    const item = snapshot.byUid.get(uid);
    if (item === undefined) throw refusal(uid, 'no active work item has this identity');
    const members = subtree(item, snapshot);
    const denial = unavailable(item, members, snapshot, options.policy ?? {}, holder);
    if (denial !== undefined) throw refusal(uid, denial);
    const higher = reason === undefined ? ready(snapshot, options.policy ?? {}, holder)[0] : undefined;
    if (higher !== undefined && higher.priority.order < item.priority.order) {
      throw refusal(uid, `higher-priority work ${higher.uid} is ready`);
    }

    const reservationId = newUid();
    const memberUids = members.map(member => member.uid);
    const inserted = await withSpan('work.queue.claim', {}, () => tx.query(`
      INSERT INTO work_reservation (reservation_uid, root_uid, member_uid, holder_uid, override_reason)
      SELECT $1::uuid, $2::uuid, member, $3::uuid, CASE WHEN member = $2::uuid THEN $5::text END
      FROM unnest($4::uuid[]) AS members(member)
      ON CONFLICT (member_uid) WHERE released_at IS NULL DO NOTHING
      RETURNING member_uid
    `, [reservationId, uid, holder, memberUids, reason ?? null]));
    if (inserted.rows.length !== memberUids.length) throw refusal(uid, 'the task or its subtree is already reserved');
    await setStatus(tx, contract, actor, members, 'in_progress');
    return { reservationId, members: memberUids, ...(reason === undefined ? {} : { override: { holder, root: uid, reason } }) };
  });
}

export async function releaseWork(owner: DatabaseOwner, manifest: KindsManifest, actor: ProducerBinding, reservationId: string): Promise<string[]> {
  const contract = graphContractOf(manifest);
  return owner.transaction('write', async tx => {
    const holder = authenticate(tx, contract, actor);
    await acquireGraphWriteLock(tx);
    if (!isCanonicalUuid(reservationId)) throw refusal(reservationId, 'invalid reservation identity');
    const released = await withSpan('work.queue.release', {}, () => tx.query<{ uid: string }>(`
      UPDATE work_reservation SET released_at = statement_timestamp()
      WHERE reservation_uid = $1::uuid AND holder_uid = $2::uuid AND released_at IS NULL
      RETURNING member_uid::text AS uid
    `, [reservationId, holder]));
    if (released.rows.length === 0) throw refusal(reservationId, 'no active reservation held by this person');
    const { byUid } = await readWork(tx, contract, manifest);
    const uids = released.rows.map(row => row.uid).sort(byCodePoint);
    const items = uids.flatMap(uid => {
      const item = byUid.get(uid);
      return item?.status === 'in_progress' ? [item] : [];
    });
    if (items.length > 0) await setStatus(tx, contract, actor, items, 'open');
    return uids;
  });
}
