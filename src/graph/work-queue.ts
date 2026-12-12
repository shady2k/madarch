/** Queue reads share a graph snapshot. Every reservation decision shares the graph writer's lock. */
import type { DatabaseOwner, OuterTransaction } from '../adapters/database-owner.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { semanticBinding } from '../knowledge/semantic-bindings.js';
import { withSpan } from '../obs/trace.js';
import { byCodePoint } from '../model/order.js';
import { isPersonAuthored, type KindsManifest } from '../product/manifest/kinds.js';
import type { EntityRefDraft, GraphContract, KeyValueDraft, StatusWorkflow, VertexDraft } from './contract.js';
import { activateGraphProducer, mayAssertVertex, producerIdentityOf, requireProducerAction, requirePublicationBinding, type ProducerBinding } from './producer-binding.js';
import { readKindAssertions, readKindsAssertions, type AssertionRecordRequest } from './records.js';
import { entityIdMap, resolveEntityId } from './entity-id.js';
import { creatingOperationOf, personWordsOf, readPersonWords } from './person-request.js';
import { isCanonicalUuid, newUid } from './uid.js';
import { acquireGraphWriteLock, graphVerticesOutsideScope, publishGraphDrafts } from './write.js';

interface ReadyWork {
  readonly uid: string;
  readonly kind: string;
  readonly effectivePriority: string | null;
  readonly queuePosition: number | null;
}

interface WorkPolicy {
  /** Suitability independent of whether the caller may see the item. */
  readonly fits?: (item: ReadyWork) => boolean;
  /** Trusted host visibility filter. Omitted for callers with unrestricted reads. */
  readonly visible?: (item: ReadyWork) => boolean;
  readonly maxActiveFeatures?: number;
}

interface WorkItem extends Omit<ReadyWork, 'effectivePriority'> {
  readonly id: number;
  readonly key: Record<string, KeyValueDraft>;
  readonly workflow: StatusWorkflow | undefined;
  readonly status: unknown;
  readonly values: Readonly<Record<string, unknown>>;
  priority: { readonly value: string | null; readonly order: number };
  featureId: number | undefined;
}

interface Reservation {
  readonly ref: EntityRefDraft;
  readonly root: WorkItem;
  readonly holder: string;
  readonly members: readonly WorkItem[];
}

export class WorkQueueRefusal extends Error {
  constructor(uid: string, reason: string, readonly code: 'queue' | 'reservation' = 'queue') {
    super(`${import.meta.path}:1: work ${uid}: ${reason}`);
  }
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
  const reservation = semanticBinding(manifest, 'subtree-hold');
  const exception = semanticBinding(manifest, 'priority-waiver');
  const { urgency, position, state } = queue.fields;
  const root = reservation.edges?.['root'];
  const holder = reservation.edges?.['holder'];
  const member = reservation.edges?.['member'];
  const task = exception.edges?.['task'];
  const author = exception.edges?.['author'];
  const reason = exception.fields['justification'];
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
  if (root?.direction !== 'from' || holder?.direction !== 'from' || member?.direction !== 'from' ||
      manifest.edges?.get(root.kind)?.behaviour !== 'reservation-root' ||
      task?.direction !== 'from' || author?.direction !== 'from' || reason === undefined) {
    throw new Error(`${manifest.file}:${reservation.line}: work reservations and queue exceptions require their declared outgoing links and a reason field`);
  }
  return {
    reservation: { kind: reservation.kind, root: root.kind, holder: holder.kind, member: member.kind },
    exception: { kind: exception.kind, task: task.kind, author: author.kind, reason },
    queueKind: queue.kind, groupKind: group.kind, groupUrgency: group.fields['urgency'],
    urgency, position, state, hierarchy, prerequisite, levels: manifest.values.get(levelSet)!.entries,
  };
}

async function readWork(tx: OuterTransaction, contract: GraphContract, manifest: KindsManifest, includeFields = false) {
  const definition = queueDefinition(manifest);
  const { queueKind, groupKind, groupUrgency, urgency, position, state, hierarchy, prerequisite } = definition;
  const relations = contract.edge.filter(edge => edge.name === hierarchy.kind || edge.name === prerequisite.kind);
  const { reservation, exception } = definition;
  const kinds = new Set([queueKind, groupKind, ...relations.flatMap(edge => [...edge.from, ...edge.to])]);
  const requests: AssertionRecordRequest[] = [
    ...contract.vertex.filter(kind => kinds.has(kind.name)).map(kind => {
      const fields = new Set([kind.statusWorkflow?.field ?? state, kind.name === groupKind ? groupUrgency : urgency, position]);
      return { sort: 'vertex' as const, kind: kind.name, fields: kind.fields.filter(field => includeFields || fields.has(field.name)).map(field => field.name) };
    }),
    { sort: 'vertex', kind: reservation.kind, fields: [] },
    { sort: 'vertex', kind: 'person', fields: includeFields ? ['label'] : [] },
    ...[...relations.map(edge => edge.name), reservation.root, reservation.holder, reservation.member]
      .map(kind => ({ sort: 'edge' as const, kind, fields: [] })),
  ];

  const records = await readKindsAssertions(tx, requests, {
    contract, currentStatement: true, currentValues: true, includeEvidence: false, selectedOnly: true,
  }, 'values');
  const levels = new Map(definition.levels.map((entry, index) => [entry.value, entry.order ?? index]));
  const items = new Map<number, WorkItem>();
  const parents = new Map<number, number>();
  const children = new Map<number, number[]>();
  const blockers = new Map<number, number[]>();
  const rootLinks = new Map<number, number>();
  const holderLinks = new Map<number, number>();
  const memberLinks = new Map<number, number[]>();
  const refs = new Map<number, EntityRefDraft>();
  const people = new Map<string, string>();
  for (const [index, request] of requests.entries()) {
    const workflow = contract.vertex.find(kind => kind.name === request.kind)?.statusWorkflow;
    for (const row of records[index]!) {
      if (request.sort === 'edge') {
        if (request.kind === hierarchy.kind) {
          parents.set(row.from!, row.to!);
          append(children, row.to!, row.from!);
        } else if (request.kind === reservation.root) {
          rootLinks.set(row.from!, row.to!);
        } else if (request.kind === reservation.holder) {
          holderLinks.set(row.from!, row.to!);
        } else if (request.kind === reservation.member) {
          append(memberLinks, row.from!, row.to!);
        } else {
          const [dependent, blocker] = prerequisite.direction === 'to' ? [row.to!, row.from!] : [row.from!, row.to!];
          append(blockers, dependent, blocker);
        }
        continue;
      }
      const ref = { kind: request.kind, uid: row.uid, key: row.key as WorkItem['key'] };
      if (!kinds.has(request.kind)) {
        refs.set(row.id, ref);
        if (request.kind === 'person' && typeof row.values['label'] === 'string') people.set(row.uid, row.values['label']);
        continue;
      }
      const level = row.values[request.kind === groupKind ? groupUrgency : urgency];
      const order = typeof level === 'string' ? levels.get(level) : undefined;
      const queuePosition = row.values[position];
      items.set(row.id, {
        ...ref, id: row.id, values: { ...row.key, ...row.values },
        workflow, status: row.values[workflow?.field ?? state],
        queuePosition: typeof queuePosition === 'number' ? queuePosition : null,
        priority: { value: order === undefined ? null : level as string, order: order ?? Infinity },
        featureId: undefined,
      });
    }
  }

  const byUid = new Map([...items.values()].map(item => [item.uid, item]));
  const reservations = new Map<string, Reservation>();
  const reserved = new Set<number>();
  for (const [id, rootId] of rootLinks) {
    const ref = refs.get(id);
    const root = items.get(rootId);
    const holder = refs.get(holderLinks.get(id) ?? -1)?.uid;
    if (ref === undefined || root === undefined || holder === undefined) {
      throw new WorkQueueRefusal(ref?.uid ?? String(id), 'active reservation has a missing root or holder');
    }
    const members = (memberLinks.get(id) ?? []).flatMap(member => {
      const item = items.get(member);
      return item === undefined ? [] : [item];
    });
    reserved.add(rootId);
    reservations.set(ref.uid!, { ref, root, holder, members });
  }

  const featurePriorities = new Map([...items.values()].filter(item => item.kind === groupKind).map(item => [item.id, item.priority]));
  const groupMembers = new Map<number, number[]>();
  for (const item of items.values()) {
    const group = [...ancestors(item.id, parents)].find(id => featurePriorities.has(id));
    item.featureId = item.kind === groupKind ? item.id : group;
    if (item.featureId !== undefined) item.priority = featurePriorities.get(item.featureId)!;
    if (group !== undefined) append(groupMembers, group, item.id);
  }

  // Strongest priorities are processed first. An upgrade can cross both a feature boundary
  // and a prerequisite link before reaching the work at the start of a critical path.
  const ordered = [...items.values()].sort((a, b) => a.priority.order - b.priority.order);
  const propagated = new Set<number>();
  for (const item of ordered) {
    if (propagated.has(item.id)) continue;
    const pending = [item];
    for (const target of pending) {
      propagated.add(target.id);
      const dependencies = satisfied(target) ? [] : (blockers.get(target.id) ?? []).filter(id => {
        const blocker = items.get(id);
        return blocker !== undefined && !satisfied(blocker);
      });
      for (const id of [...dependencies, ...groupMembers.get(target.id) ?? []]) {
        const next = items.get(id)!;
        if (next.priority.order <= item.priority.order) continue;
        next.priority = item.priority;
        pending.push(next);
      }
    }
  }
  return { items, byUid, parents, children, blockers, reserved, reservations, reservation, exception, people };
}

type WorkSnapshot = Awaited<ReturnType<typeof readWork>>;

function activePrerequisites(snapshot: WorkSnapshot, item: WorkItem): WorkItem[] {
  return (snapshot.blockers.get(item.id) ?? []).map(id => snapshot.items.get(id)).filter(blocker => blocker !== undefined);
}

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

function satisfied(item: WorkItem): boolean {
  return typeof item.status === 'string' && item.workflow?.satisfies?.includes(item.status) === true;
}

type MayClaim = (item: WorkItem) => boolean;

function visible(item: WorkItem, policy: WorkPolicy): boolean {
  return policy.visible?.(readyItem(item)) !== false;
}

const reservedWork = 'the task or its subtree is already reserved';

function unavailable(
  item: WorkItem, members: readonly WorkItem[], snapshot: WorkSnapshot, policy: WorkPolicy, holder?: string,
  mayClaim: MayClaim = () => true, allowedBlockers?: ReadonlySet<string>,
): string | undefined {
  if (members.some(member => snapshot.reserved.has(member.id)) ||
      [...ancestors(item.id, snapshot.parents)].some(id => snapshot.reserved.has(id))) {
    return reservedWork;
  }
  if (item.workflow?.queue === undefined) return 'the kind has no queue status workflow';
  const ids = new Set(members.map(member => member.id));
  for (const member of members) {
    if (member !== item && satisfied(member)) continue;
    const queue = member.workflow?.queue;
    if (queue !== undefined) {
      if (member.status != null && member.status !== queue.ready) {
        return visible(member, policy) ? `work ${member.uid} is ${String(member.status)}` : 'work in the subtree is unavailable';
      }
      if (!mayClaim(member) || policy.fits?.(readyItem(member)) === false) return 'the actor cannot claim this work';
    }
    const blocker = (snapshot.blockers.get(member.id) ?? []).map(id => snapshot.items.get(id)).find(candidate =>
      candidate !== undefined && (member === item || !ids.has(candidate.id)) && !satisfied(candidate) && !allowedBlockers?.has(candidate.uid));
    if (blocker !== undefined) {
      return visible(member, policy) && visible(blocker, policy) ?
        `work ${member.uid} is blocked by ${blocker.uid}` : 'work is blocked by an undisclosed prerequisite';
    }
  }
  if (holder !== undefined && policy.maxActiveFeatures !== undefined) {
    const heldFeatures = new Set([...snapshot.reservations.values()].filter(row => row.holder === holder)
      .flatMap(row => subtree(row.root, snapshot).map(member => member.featureId)).filter(id => id !== undefined));
    const added = members.some(member => member.featureId !== undefined && !heldFeatures.has(member.featureId));
    for (const member of members) if (member.featureId !== undefined) heldFeatures.add(member.featureId);
    if (added && heldFeatures.size > policy.maxActiveFeatures) return 'the holder has reached the active feature cap';
  }
}

function ready(snapshot: WorkSnapshot, policy: WorkPolicy, holder?: string, mayClaim?: MayClaim): WorkItem[] {
  return [...snapshot.items.values()]
    .filter(item => item.workflow?.queue !== undefined && unavailable(item, subtree(item, snapshot), snapshot, policy, holder, mayClaim) === undefined)
    .sort((a, b) => a.priority.order - b.priority.order ||
      (a.queuePosition ?? Infinity) - (b.queuePosition ?? Infinity) || byCodePoint(a.uid, b.uid));
}

export async function readyWork(
  owner: DatabaseOwner, manifest: KindsManifest, policy: WorkPolicy & { readonly holder?: string } = {},
): Promise<ReadyWork[]> {
  return owner.transaction('snapshot', async tx =>
    ready(await readWork(tx, graphContractOf(manifest), manifest), policy, policy.holder)
      .filter(item => visible(item, policy)).map(readyItem));
}

/** Include retained identities so a withdrawn item can never make a prefix name different work. */
export async function workIdentities(tx: OuterTransaction): Promise<string[]> {
  return withSpan('db.work.identities', { 'db.system': 'postgres' }, async () =>
    (await tx.query<{ uid: string }>('SELECT uid::text AS uid FROM node WHERE context_id=1')).rows.map(row => row.uid));
}

export async function resolveWorkRef(tx: OuterTransaction, manifest: KindsManifest, prefix: string, reference: string) {
  const uid = resolveEntityId(prefix, reference, await workIdentities(tx));
  const definition = queueDefinition(manifest);
  const contract = graphContractOf(manifest);
  const kindNames = [...new Set([definition.queueKind, definition.groupKind, ...contract.edge
    .filter(edge => edge.name === definition.hierarchy.kind || edge.name === definition.prerequisite.kind)
    .flatMap(edge => [...edge.from, ...edge.to])])];
  const row = (await withSpan('db.work.resolve', { 'db.system': 'postgres' }, () => tx.query<{ kind: string }>(
    'SELECT e.name AS kind FROM node n JOIN entity e ON e.id=n.entity_id WHERE n.uid=$1::uuid AND n.context_id=1 AND e.name=ANY($2::text[]) AND graph_vertex_active(n.id,e.name,1)',
    [uid, kindNames],
  ))).rows[0];
  if (row === undefined) throw new WorkQueueRefusal(uid, 'no active work item has this identity');
  return { kind: row.kind, uid, key: {} };
}

export function workComment(manifest: KindsManifest, contract: GraphContract, targetKind: string) {
  const binding = manifest.semanticBindings?.get('work-comment');
  const attachment = binding?.edges?.['attachment'];
  const author = binding?.edges?.['author'];
  const text = binding?.fields['text'];
  const time = binding?.fields['time'];
  if (binding === undefined || attachment?.direction !== 'from' || author?.direction !== 'from'
    || text === undefined || time === undefined) return undefined;
  if (!contract.edge.some(edge => edge.name === attachment.kind && edge.to.includes(targetKind))) return undefined;
  return { kind: binding.kind, attachment: attachment.kind, author: author.kind, text, time, externalAuthor: binding.fields['externalAuthor'] };
}

interface WorkExternalReference { system: string; externalId: string }

async function readWorkExternalReferences(tx: OuterTransaction, contract: GraphContract, manifest: KindsManifest, subjects: number[]) {
  const references = new Map<number, WorkExternalReference[]>();
  const binding = manifest.mapping?.get('beads')?.externalReference;
  if (binding === undefined || subjects.length === 0) return references;
  const selector = { contract, currentValues: true, includeEvidence: false, selectedOnly: true } as const;
  const [edges] = await readKindsAssertions(tx, [{ sort: 'edge', kind: binding.edge, fields: [],
    edgeEndpoints: { direction: 'from', ids: subjects } }], selector, 'values');
  if (edges!.length === 0) return references;
  const [targets] = await readKindsAssertions(tx, [{ sort: 'vertex', kind: binding.kind, fields: [],
    subjectIds: [...new Set(edges!.map(edge => edge.to!))] }], selector, 'values');
  const byId = new Map(targets!.map(target => [target.id, target.key]));
  for (const edge of edges!) {
    const key = byId.get(edge.to!);
    const system = key?.[binding.fields['system']!];
    const externalId = key?.[binding.fields['externalId']!];
    if (typeof system !== 'string' || typeof externalId !== 'string') {
      throw new WorkQueueRefusal(edge.uid, 'external reference is missing its source identity');
    }
    const entries = references.get(edge.from!) ?? [];
    entries.push({ system, externalId });
    references.set(edge.from!, entries);
  }
  for (const entries of references.values()) {
    entries.sort((a, b) => byCodePoint(a.system, b.system) || byCodePoint(a.externalId, b.externalId));
  }
  return references;
}

async function readWorkComments(tx: OuterTransaction, contract: GraphContract, manifest: KindsManifest, subjects: number[],
  comment: NonNullable<ReturnType<typeof workComment>>) {
  const selector = { contract, currentValues: true, includeEvidence: false, selectedOnly: true } as const;
  const [edges] = await readKindsAssertions(tx, [{ sort: 'edge', kind: comment.attachment, fields: [],
    edgeEndpoints: { direction: 'to', ids: subjects } }], selector, 'values');
  if (!edges!.length) return new Map<number, WorkComment[]>();
  const fields = [comment.text, comment.time, ...(comment.externalAuthor === undefined ? [] : [comment.externalAuthor])];
  const [records] = await readKindsAssertions(tx, [{ sort: 'vertex', kind: comment.kind, fields,
    subjectIds: edges!.map(edge => edge.from!) }], selector);
  const references = await readWorkExternalReferences(tx, contract, manifest, records!.map(record => record.id));
  const comments = new Map(records!.map(record => {
    const externalAuthor = comment.externalAuthor === undefined ? undefined : record.values[comment.externalAuthor];
    const externalReferences = references.get(record.id);
    return [record.id, { uid: record.uid, text: String(record.values[comment.text]), at: String(record.values[comment.time]),
      ...(typeof externalAuthor === 'string' ? { externalAuthor } : {}),
      ...(externalReferences === undefined ? {} : { externalReferences }),
      author: typeof externalAuthor === 'string' ? null : record.selectedAssertions.find(row => row.property === comment.text)?.author ?? null,
    }] as const;
  }));
  const bySubject = new Map<number, WorkComment[]>();
  for (const edge of edges!) {
    const comment = comments.get(edge.from!);
    if (comment === undefined) throw new WorkQueueRefusal(edge.uid, 'attached comment is missing');
    const entries = bySubject.get(edge.to!) ?? [];
    entries.push(comment);
    bySubject.set(edge.to!, entries);
  }
  for (const entries of bySubject.values()) entries.sort((a, b) => byCodePoint(a.at, b.at) || byCodePoint(a.uid, b.uid));
  return bySubject;
}

interface WorkComment { uid: string; text: string; at: string; author: string | null; externalAuthor?: string; externalReferences?: WorkExternalReference[] }

async function workDetails(tx: OuterTransaction, contract: GraphContract, manifest: KindsManifest, snapshot: WorkSnapshot) {
  const idsByKind = new Map<string, number[]>();
  for (const item of snapshot.items.values()) {
    const ids = idsByKind.get(item.kind) ?? [];
    ids.push(item.id);
    idsByKind.set(item.kind, ids);
  }
  const histories = new Map((await readKindsAssertions(tx, [...idsByKind].map(([kind, subjectIds]) => ({
    sort: 'vertex' as const, kind, fields: contract.vertex.find(vertex => vertex.name === kind)!.fields.map(field => field.name), subjectIds,
  })), { contract, includeEvidence: false })).flat().map(record => [record.id, record.assertions]));
  const operations = new Set<string>();
  const commentSubjects: number[] = [];
  let binding: ReturnType<typeof workComment>;
  for (const item of snapshot.items.values()) {
    if (item.values['description'] == null) {
      const operation = creatingOperationOf(histories.get(item.id) ?? []);
      if (operation !== undefined) operations.add(operation);
    }
    const comment = workComment(manifest, contract, item.kind);
    if (comment !== undefined) {
      binding = comment;
      commentSubjects.push(item.id);
    }
  }
  const words = await readPersonWords(tx, [...operations], contract);
  const references = await readWorkExternalReferences(tx, contract, manifest, [...snapshot.items.keys()]);
  const comments = binding === undefined ? new Map<number, WorkComment[]>() : await readWorkComments(tx, contract, manifest, commentSubjects, binding);
  const reservations = new Map<number, Reservation>();
  for (const hold of snapshot.reservations.values()) {
    for (const item of [hold.root, ...hold.members]) reservations.set(item.id, hold);
  }
  return (item: WorkItem) => {
    const history = histories.get(item.id) ?? [];
    const existence = history.filter(row => row.property === '$exists' && row.operation === 'assert');
    const createdAt = existence.map(row => row.recordedAt).sort(byCodePoint)[0];
    const entries = comments.get(item.id) ?? [];
    const updatedAt = [...history.map(row => row.recordedAt), ...entries.map(entry => entry.at)].sort(byCodePoint).at(-1);
    if (createdAt === undefined || updatedAt === undefined) throw new WorkQueueRefusal(item.uid, 'work history has no timestamps');
    const request = words.get(creatingOperationOf(history) ?? '')?.request.text;
    const hold = reservations.get(item.id);
    const externalReferences = references.get(item.id);
    return {
      labels: item.values['labels'] ?? [], body: String(item.values['description'] ?? request ?? ''),
      ...(externalReferences === undefined ? {} : { externalReferences }),
      values: Object.fromEntries((contract.vertex.find(kind => kind.name === item.kind)?.fields ?? [])
        .filter(field => Object.hasOwn(item.values, field.name)).map(field => [field.name, item.values[field.name]])),
      blockedBy: activePrerequisites(snapshot, item).map(blocker => blocker.uid).sort(byCodePoint),
      createdAt, updatedAt, holder: hold === undefined ? null : snapshot.people.get(hold.holder) ?? hold.holder,
      reservationId: hold?.ref.uid ?? null,
      comments: entries.map(entry => ({ ...entry, author: entry.externalAuthor ?? snapshot.people.get(entry.author ?? '') ?? entry.author ?? '' })),
    };
  };
}

export interface WorkListFilters {
  readonly kind?: string;
  readonly parent?: string;
  readonly priority?: string;
  readonly status?: string;
  readonly ready?: boolean;
  readonly details?: boolean;
}

export async function workView(tx: OuterTransaction, manifest: KindsManifest, prefix: string, reference?: string, details = false, filters: WorkListFilters = {}) {
  const contract = graphContractOf(manifest);
  const snapshot = await readWork(tx, contract, manifest, true);
  const identities = await workIdentities(tx);
  const ids = entityIdMap(prefix, identities);
  const queue = ready(snapshot, {});
  const readyIds = new Set(queue.map(item => item.uid));
  const summary = (item: WorkItem) => ({
    ...readyItem(item), id: ids.get(item.uid)!, status: typeof item.status === 'string' ? item.status : null,
    title: String(item.values[manifest.kinds.get(item.kind)?.title ?? 'title'] ?? item.values['name'] ?? item.kind),
    ready: readyIds.has(item.uid),
    parent: snapshot.items.get(snapshot.parents.get(item.id) ?? -1)?.uid ?? null,
  });
  const ordered = [...snapshot.items.values()].sort((a, b) => a.priority.order - b.priority.order
    || (a.queuePosition ?? Infinity) - (b.queuePosition ?? Infinity) || byCodePoint(a.uid, b.uid));
  if (reference === undefined) {
    const describe = details ? await workDetails(tx, contract, manifest, snapshot) : undefined;
    const parent = filters.parent === undefined ? undefined : resolveEntityId(prefix, filters.parent, identities);
    if (parent !== undefined && !snapshot.byUid.has(parent)) throw new WorkQueueRefusal(parent, 'no active work item has this identity');
    const items = (filters.ready ? queue : ordered).map(item => ({ ...summary(item), ...describe?.(item) }))
      .filter(item => (filters.kind === undefined || item.kind === filters.kind)
        && (filters.priority === undefined || item.effectivePriority === filters.priority)
        && (filters.status === undefined || item.status === filters.status)
        && (parent === undefined || item.parent === parent));
    return { items, item: null, available: true };
  }
  const uid = resolveEntityId(prefix, reference, identities);
  const item = snapshot.byUid.get(uid);
  if (item === undefined) throw new WorkQueueRefusal(uid, 'no active work item has this identity');
  const relations = (ids: readonly number[]) => ids.map(id => snapshot.items.get(id)).filter(item => item !== undefined)
    .sort((a, b) => byCodePoint(a.uid, b.uid)).map(summary);
  const reservation = [...snapshot.reservations.values()].find(hold => hold.root === item || hold.members.includes(item));
  const comment = workComment(manifest, contract, item.kind);
  const comments = comment === undefined ? [] : ((await readWorkComments(tx, contract, manifest, [item.id], comment)).get(item.id) ?? []).map(entry => ({
    ...entry, authorName: entry.externalAuthor ?? (entry.author === null ? null : snapshot.people.get(entry.author) ?? null),
  }));
  const values = Object.fromEntries((contract.vertex.find(kind => kind.name === item.kind)?.fields ?? [])
    .filter(field => Object.hasOwn(item.values, field.name)).map(field => [field.name, item.values[field.name]]));
  const [history] = await readKindAssertions(tx, 'vertex', item.kind, [], { subjectUids: [uid], contract });
  const assertions = history?.assertions ?? [];
  const createdBy = assertions.filter(row => row.property === '$exists' && row.operation === 'assert')
    .sort((a, b) => a.recordedSequence < b.recordedSequence ? -1 : a.recordedSequence > b.recordedSequence ? 1 : 0)[0]?.operationUid;
  const words = await personWordsOf(tx, { kind: item.kind, createdBy, operations: assertions.map(row => row.operationUid) }, contract);
  return { items: null, available: true, item: {
    ...summary(item), values, request: words.request ?? null, clarifications: words.clarifications,
    parentItem: relations([snapshot.parents.get(item.id) ?? -1])[0] ?? null,
    blockedBy: relations(snapshot.blockers.get(item.id) ?? []),
    blocks: relations([...snapshot.blockers].filter(([, blockers]) => blockers.includes(item.id)).map(([id]) => id)),
    comments, canComment: comment !== undefined,
    transitions: item.workflow === undefined || !isPersonAuthored(manifest.kinds.get(item.kind)) ? [] : item.workflow.statuses.filter(status =>
      item.status == null || item.workflow!.transitions.some(rule => rule.from === item.status && rule.to === status)),
    reservation: reservation === undefined ? null : { id: reservation.ref.uid!, holder: reservation.holder,
      holderName: snapshot.people.get(reservation.holder) ?? null, root: reservation.root.uid },
  } };
}

function authenticate(tx: OuterTransaction, contract: GraphContract, actor: ProducerBinding): string {
  requirePublicationBinding(tx, contract, actor, 1);
  const principal = producerIdentityOf(actor);
  if (principal.kind !== 'person') throw new WorkQueueRefusal(principal.principalUid, 'a reservation requires a person as its holder');
  return principal.principalUid;
}

function statusDrafts(items: readonly WorkItem[], actor: ProducerBinding, phase: 'ready' | 'claimed'): VertexDraft[] {
  return items.flatMap(item => {
    const workflow = item.workflow;
    if (workflow?.queue === undefined || satisfied(item)) return [];
    if (phase === 'ready' && item.status !== workflow.queue.claimed) return [];
    return [{
      kind: item.kind, uid: item.uid, key: item.key, values: { [workflow.field]: workflow.queue[phase] },
      selectedFields: [workflow.field], producer: actor.producer, producerVersion: actor.version,
    }];
  });
}

export async function claimWork(
  owner: DatabaseOwner, manifest: KindsManifest, actor: ProducerBinding, uid: string,
  options: { readonly overrideReason?: string; readonly policy?: WorkPolicy; readonly allowedBlockers?: readonly string[]; readonly prefix?: string } = {},
) {
  const contract = graphContractOf(manifest);
  return owner.transaction('write', async tx => {
    const holder = authenticate(tx, contract, actor);
    await acquireGraphWriteLock(tx);
    const reason = options.overrideReason?.trim();
    if (reason !== undefined) {
      requireProducerAction(actor, 'override-work-order');
      if (reason === '') throw new WorkQueueRefusal(uid, 'an override needs a reason');
    }
    const snapshot = await readWork(tx, contract, manifest);
    const item = snapshot.byUid.get(uid);
    const policy = options.policy ?? {};
    if (item === undefined || !visible(item, policy)) throw new WorkQueueRefusal(uid, 'no available work item has this identity');
    const capability = await activateGraphProducer(tx, contract, actor);
    const outside = new Set(await graphVerticesOutsideScope(
      tx, contract, capability, [...snapshot.items.keys()].map(String), 1,
    ));
    const mayClaim = (candidate: WorkItem) =>
      !outside.has(String(candidate.id)) && mayAssertVertex(actor, candidate.kind, candidate.workflow!.field);
    const members = subtree(item, snapshot);
    const allowedBlockers = new Set<string>();
    if (options.allowedBlockers?.length) {
      const identities = await workIdentities(tx);
      for (const reference of options.allowedBlockers) allowedBlockers.add(resolveEntityId(options.prefix ?? '', reference, identities));
    }
    const denial = unavailable(item, members, snapshot, policy, holder, mayClaim, allowedBlockers);
    if (denial !== undefined) throw new WorkQueueRefusal(uid, denial, denial === reservedWork ? 'reservation' : 'queue');
    const directBlockers = new Set(activePrerequisites(snapshot, item).map(blocker => blocker.uid));
    for (const blocker of allowedBlockers) {
      if (!directBlockers.has(blocker)) throw new WorkQueueRefusal(uid, `allowed blocker ${blocker} is not a prerequisite of this work`);
    }
    const higher = reason === undefined ? ready(snapshot, policy, holder, mayClaim)[0] : undefined;
    if (higher !== undefined && higher.priority.order < item.priority.order) {
      throw new WorkQueueRefusal(uid, visible(higher, policy) ? `higher-priority work ${higher.uid} is ready` : 'undisclosed higher-priority work is ready');
    }

    const { reservation, exception } = snapshot;
    const reservationId = newUid();
    const producer = { producer: actor.producer, producerVersion: actor.version };
    const record = { kind: reservation.kind, uid: reservationId, key: {} };
    const person = { kind: 'person', uid: holder, key: {} };
    const vertices = [...statusDrafts(members, actor, 'claimed'), { ...record, ...producer }];
    const edges = [
      { kind: reservation.root, from: record, to: item, ...producer },
      { kind: reservation.holder, from: record, to: person, ...producer },
      ...members.map(member => ({ kind: reservation.member, from: record, to: member, ...producer })),
    ];
    if (reason !== undefined) {
      const audit = { kind: exception.kind, uid: newUid(), key: {} };
      vertices.push({ ...audit, values: { [exception.reason]: reason }, ...producer });
      edges.push({ kind: exception.task, from: audit, to: item, ...producer },
        { kind: exception.author, from: audit, to: person, ...producer });
    }
    await publishGraphDrafts(tx, contract, { vertices, edges, removals: [] });
    return { reservationId, members: members.map(member => member.uid), ...(reason === undefined ? {} : { override: { holder, root: uid, reason } }) };
  });
}

export async function releaseWork(owner: DatabaseOwner, manifest: KindsManifest, actor: ProducerBinding, reservationId: string): Promise<string[]> {
  const contract = graphContractOf(manifest);
  return owner.transaction('write', async tx => {
    const holder = authenticate(tx, contract, actor);
    await acquireGraphWriteLock(tx);
    if (!isCanonicalUuid(reservationId)) throw new WorkQueueRefusal(reservationId, 'invalid reservation identity');
    const snapshot = await readWork(tx, contract, manifest);
    const active = snapshot.reservations.get(reservationId);
    if (active?.holder !== holder) throw new WorkQueueRefusal(reservationId, 'no active reservation held by this person', 'reservation');

    // The root link defines an active hold. Its withdrawal preserves the historical
    // membership and holder, including members moved after the claim.
    await activateGraphProducer(tx, contract, actor);
    await publishGraphDrafts(tx, contract, {
      vertices: statusDrafts(active.members, actor, 'ready'),
      edgeRemovals: [{ kind: snapshot.reservation.root, from: active.ref, to: active.root, producer: actor.producer }],
      removals: [],
    });
    return active.members.map(member => member.uid).sort(byCodePoint);
  });
}
