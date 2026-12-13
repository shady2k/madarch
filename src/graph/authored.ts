/** Manifest-driven authoring of graph entities; all mutations go through the graph writer. */
import { isCanonicalUuid, randomBirthUid } from './uid.js';
import type { WriteCapability } from './write.js';
import type { OuterTransaction } from '../adapters/database-owner.js';
import { endpointKindNames, graphContractVersion, type EdgeDraft, type EntityRefDraft, type FieldContract, type GraphContract, type KeyValueDraft, type VertexContract } from '../graph/contract.js';
import { acquireGraphWriteLock, bindWriteCapability, ensureVertex, publishGraphDrafts, removeEntity, requireWriteCapability, storedReference, UidBirthCollision, writeAssertion } from '../graph/write.js';
import { withAssertionContract } from './system-contract.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { writeContractOf } from './graph-writes.js';
import { isPersonAuthored, type KindDecl, type KindsManifest } from '../product/manifest/kinds.js';
import { withSpan } from '../obs/trace.js';
import { byCodePoint } from '../model/order.js';
import { activeExistenceSql, assertionRevision, loadAssertions, type StoredAssertion } from './assertion-read.js';
import { activateGraphProducer, producerIdentityOf, requireProducerAction, requirePublicationBinding, type ProducerBinding } from './producer-binding.js';
import { selectAssertions } from './assertion-selection.js';
import { catalogueRequests, parseRequest } from './door-contract.js';
import { fieldPath, fits, GraphRefusal } from './validation.js';
import { entityId, EntityIdRefusal, resolveEntityId } from './entity-id.js';
import { creatingAssertionOf, creatingOperationOf, personWordsOf, requestBytes, type PersonRequest, RequestRefusal } from './person-request.js';
import { readPublishedManifestWithRevision } from './manifest-publication.js';

export type AuthoredAction = 'list' | 'read' | 'create' | 'edit' | 'delete' | 'schema';
export interface AuthoredArguments {
  readonly uid?: string;
  readonly values?: Readonly<Record<string, unknown>>;
  readonly keyEdges?: Readonly<Record<string, string>>;
  readonly words?: string;
  readonly ifRevision?: string;
  readonly recordUnchanged?: boolean;
}
export interface AuthoredEntity {
  readonly uid: string;
  readonly revision: string;
  readonly id: string;
  readonly values: Readonly<Record<string, unknown>>;
  readonly assertions: readonly Record<string, unknown>[];
}
export interface AuthoredResult {
  readonly kind: string;
  readonly fields: readonly FieldContract[];
  readonly entities?: readonly AuthoredEntity[];
  readonly entity?: AuthoredEntity;
  /**
   * The person's original request that created the entity a read names (Q1.5): kept verbatim with who wrote it and when,
   * apart from the entity's own fields, which hold the editable interpretation. Absent for a list, and for an entity a
   * plugin, an agent or a migration created without words.
   */
  readonly request?: PersonRequest;
  /** The words of every later operation that wrote the entity, in the order the store recorded them, absent when there are none. */
  readonly clarifications?: readonly PersonRequest[];
}
export class AuthoredRefusal extends Error {
  readonly field: string | undefined;
  constructor(readonly status: number, message: string, readonly conflict?: { readonly field: string; readonly current: unknown; readonly author: string }, readonly refusal?: GraphRefusal) {
    super(`${import.meta.path}:1: ${message}`);
    this.field = message.startsWith('field "') ? message.slice(7, message.indexOf('"', 7)) : undefined;
  }
}

/** Fence a prepared author binding against catalogue updates until its write commits. */
export async function checkAuthoredPublication(tx: OuterTransaction, expectedRevision: string, cache: Map<string, KindsManifest>): Promise<void> {
  await acquireGraphWriteLock(tx);
  const current = await readPublishedManifestWithRevision(tx, {}, cache);
  if (current?.revision !== expectedRevision) throw new AuthoredRefusal(409, 'The published catalogue changed. Retry the operation.');
}

const UID_BIRTH_ATTEMPTS = 4;

async function createAuthoredIdentity(tx: OuterTransaction, contract: GraphContract, ref: EntityRefDraft, random: boolean) {
  if (!random) return await ensureVertex(tx, contract, ref, 1);
  for (let attempt = 1; ; attempt++) {
    try {
      return await ensureVertex(tx, contract, { ...ref, uid: randomBirthUid() }, 1, 'birth');
    } catch (error) {
      if (!(error instanceof UidBirthCollision)) throw error;
      if (attempt === UID_BIRTH_ATTEMPTS) throw new AuthoredRefusal(409, `uid: could not allocate an unused identity after ${attempt} attempts (${error.message})`);
    }
  }
}

async function resolveAuthoredKeyEdges(tx: OuterTransaction, contract: GraphContract, manifest: KindsManifest, declaration: KindDecl, vertex: VertexContract, named: NonNullable<AuthoredArguments['keyEdges']>, ownerUid?: string) {
  const resolved: Record<string, EntityRefDraft> = Object.create(null);
  const roles = vertex.keyEdges ?? [];
  const member = declaration.member;
  const catalogue = manifest.catalog;
  const entry = catalogue?.kinds.get(vertex.name);
  for (const role of roles) {
    const uid = named[role.role]!;
    const path = fieldPath('/keyEdges', role.role);
    if (!isCanonicalUuid(uid)) throw new GraphRefusal(path, 'a canonical parent UID', uid);
    const edge = contract.edge.find(edge => edge.name === role.edge)!;
    const allowedKinds = endpointKindNames(role.direction === 'from' ? edge.to : edge.from, contract.vertex);
    const direction = role.direction === 'from' ? 'out' : 'in';
    // A member can name the catalogue relation separately from its concrete graph edge.
    const matchesMember = member?.direction === direction && (member.relation === role.edge ||
      (roles.length === 1 && member.property === undefined && member.parentKind !== undefined && allowedKinds.includes(member.parentKind)));
    const relation = matchesMember ? member.relation : role.edge;
    if (entry !== undefined && catalogue?.schema.relations.has(relation) &&
        !(direction === 'out' ? entry.relationsOut : entry.relationsIn).includes(relation)) {
      throw new GraphRefusal(path, `a catalogue relation permitted ${direction} of ${vertex.name}`, relation);
    }
    const found = (await withSpan('graph.authored.keyParent', { 'authored.role': role.role }, () => tx.query<{ id: string; kind: string }>(
      `SELECT n.id::text, k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id
       WHERE n.uid=$1::uuid AND n.context_id=1 AND graph_vertex_active(n.id,k.name,1)`, [uid],
    ))).rows[0];
    if (found === undefined) {
      const refusal = new GraphRefusal(path, 'an active parent in this product', uid);
      throw new AuthoredRefusal(404, refusal.message, undefined, refusal);
    }
    const memberParent = matchesMember ? member.parentKind : undefined;
    if (!allowedKinds.includes(found.kind) || (memberParent !== undefined && found.kind !== memberParent)) {
      throw new GraphRefusal(path, (memberParent === undefined ? allowedKinds : [memberParent]).join(' or '), found.kind);
    }
    if (ownerUid !== undefined) {
      const history = await loadAssertions(tx, 'vertex', found.kind, ['$exists'], [Number(found.id)]);
      const birth = creatingAssertionOf(history);
      if (birth?.author !== ownerUid || birth.source !== ownerUid) {
        throw new AuthoredRefusal(403, 'This grant cannot add children to that parent.');
      }
    }
    resolved[role.role] = { kind: found.kind, key: {}, uid };
  }
  return resolved;
}

function validate(fields: readonly FieldContract[], values: Readonly<Record<string, unknown>>, required: boolean): void {
  for (const name of Object.keys(values)) if (!fields.some((field) => field.name === name)) throw new AuthoredRefusal(400, `field ${JSON.stringify(name)}: not declared by this kind`);
  for (const field of fields) {
    const value = values[field.name];
    if (value === undefined && !required) continue;
    if (value === null || value === undefined) {
      if (field.nullable === true) continue;
      throw new AuthoredRefusal(400, `field ${JSON.stringify(field.name)}: a value is required`);
    }
    const valid = fits(field, value);
    if (!valid) throw new AuthoredRefusal(400, `field ${JSON.stringify(field.name)}: expected ${field.type}`);
  }
}

export async function authoredEntity(tx: OuterTransaction, manifest: KindsManifest, prefix: string, person: ProducerBinding | undefined, action: AuthoredAction, kind: string, args: AuthoredArguments = {}, link?: (entity: EntityRefDraft) => readonly Omit<EdgeDraft, 'producer' | 'producerVersion'>[]): Promise<AuthoredResult> {
  return await withSpan('graph.authored', { 'authored.action': action, 'authored.kind': kind }, async () => {
  const declaration = manifest.kinds.get(kind);
  const identity = person === undefined ? undefined : producerIdentityOf(person);
  const delegated = identity?.kind === 'agent' && action === 'create';
  if (delegated) requireProducerAction(person!, 'create-authored');
  if (declaration === undefined || (!delegated && !isPersonAuthored(declaration))) {
    throw new AuthoredRefusal(400, `kind ${JSON.stringify(kind)}: this product does not let a person author it`);
  }
  const contract = withAssertionContract(writeContractOf(manifest));
  const vertex = contract.vertex.find((held) => held.name === kind);
  if (vertex === undefined) throw new AuthoredRefusal(400, `kind ${JSON.stringify(kind)}: no field contract is declared`);
  const inherited = manifest.kinds.get(kind)?.systemBase?.fields ?? [];
  const authorable = vertex.fields.filter((field) => !inherited.some((base) => base.name === field.name));
  try { parseRequest(catalogueRequests(contract).authored(kind, action, authorable), args); }
  catch (error) {
    if (!(error instanceof GraphRefusal)) throw error;
    throw new AuthoredRefusal(400, error.message, undefined, error);
  }
  const result = { kind, fields: vertex.fields };
  if (action === 'schema') return { ...result, fields: authorable };
  if (action === 'create' && declaration.uidBirth === 'random' && args.uid !== undefined) {
    throw new AuthoredRefusal(400, 'uid: a new identity is assigned at birth');
  }
  let admitted: WriteCapability | undefined;
  if (action !== 'list' && action !== 'read') {
    if (person !== undefined) {
      requirePublicationBinding(tx, graphContractOf(manifest), person, 1);
      if (!delegated && identity?.kind !== 'person') throw new AuthoredRefusal(403, 'authored writes require a person principal');
    } else {
      admitted = requireWriteCapability(tx);
      const principal = await tx.query<{ kind: string }>('SELECT k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.uid=$1::uuid', [admitted.principalUid]);
      if (principal.rows[0]?.kind !== 'person') throw new AuthoredRefusal(403, 'authored writes require a person principal');
    }
  }
  const producer = identity?.producer ?? admitted?.sourceUid ?? '';
  async function authorize(): Promise<void> {
    return await withSpan('graph.authored.authorize', {}, async () => {
    if (admitted === undefined) {
      admitted = await activateGraphProducer(tx, graphContractOf(manifest), person!, 1);
      admitted = { ...admitted, contractVersion: graphContractVersion(contract) };
    }
    bindWriteCapability(tx, { ...admitted, permissions: [...admitted.permissions, { kind: 'system.operation', properties: ['words'], assert: true, retractOwn: false }] });
    if (args.words !== undefined) {
      // The words are the person's request: they are kept as the bytes they are, so text the encoding cannot carry exactly
      // is refused here rather than stored as something the person did not write (Q1.5).
      try { requestBytes(args.words); } catch (error) { if (error instanceof RequestRefusal) throw new AuthoredRefusal(400, error.reason); throw error; }
      const operation = await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid=$1::uuid', [admitted.operationUid]);
      await writeAssertion(tx, contract, { sort: 'vertex', kind: 'system.operation', subjectId: operation.rows[0]!.id, property: 'words', operation: 'assert', value: args.words });
    }
    });
  }
  // Check revisions and abbreviate a newly allocated UID against identities visible under the writer's lock.
  if (action !== 'list' && action !== 'read') await acquireGraphWriteLock(tx);
  const now = new Date().toISOString();
  const active = activeExistenceSql('vertex', 'n', [kind], { validAt: now, recordedAt: now, contexts: [1] });
  const identities = (await tx.query<{ node_id: string; uid: string; key: Record<string, KeyValueDraft>; removed: boolean }>(
    `SELECT n.id::text AS node_id, n.uid::text AS uid, n.key, NOT ${active} AS removed FROM node n JOIN entity e ON e.id = n.entity_id WHERE e.name = $1 AND n.context_id = 1 ORDER BY n.uid${action === 'edit' || action === 'delete' ? ' FOR UPDATE OF n' : ''}`, [kind],
  )).rows;
  const all = identities.map((node) => node.uid);
  const nodes = identities.filter((node) => !node.removed);
  async function history(node: typeof nodes[number]): Promise<StoredAssertion[]> {
    return await withSpan('graph.authored.history', {}, async () => await loadAssertions(tx, 'vertex', kind, ['$exists', ...vertex!.fields.map((field) => field.name)], [Number(node.node_id)]));
  }
  async function view(node: typeof nodes[number], loaded?: StoredAssertion[]): Promise<AuthoredEntity> {
    const assertions = loaded ?? await history(node);
    const values: Record<string, unknown> = {};
    for (const field of vertex!.fields) {
      const selectedAt = new Date().toISOString();
      const selected = selectAssertions(assertions.filter((row) => row.property === field.name), { validAt: selectedAt, recordedAt: selectedAt, contexts: [1] });
      values[field.name] = selected.selected?.value ?? null;
    }
    return { uid: node.uid, revision: assertionRevision(assertions), id: entityId(prefix, node.uid, all), values,
      assertions: assertions.map((row) => ({ ...row, recordedSequence: String(row.recordedSequence) })) };
  }
  if (action === 'list') return { ...result, entities: await Promise.all(nodes.map((held) => view(held))) };
  let node: typeof nodes[number] | undefined;
  if (action !== 'create') {
    // A typed reference names one identity or is refused with its candidates: the shortest-prefix rule the id is shown by
    // is also the rule it is read back by (Q1.1).
    let named: string;
    try { named = resolveEntityId(prefix, args.uid ?? '', all); } catch (error) {
      if (error instanceof EntityIdRefusal) throw new AuthoredRefusal(error.status, error.reason);
      throw error;
    }
    node = identities.find((held) => held.uid === named)!;
    if (node.removed) throw new AuthoredRefusal(404, `uid ${JSON.stringify(args.uid)}: entity was deleted (entity not found)`);
    if (action === 'read') {
      // One read of the entity's history answers the entity, the request that created it and the clarifications added later:
      // nothing here reads the node or its existence assertions a second time (Q1.5).
      const assertions = await history(node);
      const words = await personWordsOf(tx, { kind, createdBy: creatingOperationOf(assertions), operations: assertions.map((row) => row.operationUid) }, graphContractOf(manifest));
      return { ...result, entity: await view(node, assertions), ...(words.request === undefined ? {} : { request: words.request }), ...(words.clarifications.length === 0 ? {} : { clarifications: words.clarifications }) };
    }
  }
  if (action === 'delete') {
    const entity = await view(node!);
    if (args.ifRevision !== undefined) {
      const rows = await history(node!);
      const baseline = rows.find((row) => String(row.recordedSequence) === args.ifRevision);
      if (baseline === undefined) throw new AuthoredRefusal(412, `revision ${JSON.stringify(args.ifRevision)}: no such revision for this entity`);
      if (entity.revision !== args.ifRevision) throw new AuthoredRefusal(412, `entity changed since revision ${args.ifRevision}; current revision ${entity.revision}`);
    }
    await authorize();
    const ref = vertex.keyEdges?.length ? await storedReference(tx, contract, { kind, key: {}, uid: node!.uid }) : { kind, key: node!.key, uid: node!.uid };
    await removeEntity(tx, contract, { ...ref, producer }, 1);
    return { ...result, entity };
  }
  const values = args.values ?? {};
  const declaredFields = new Set(declaration.fields?.map(field => field.name) ?? []);
  validate(vertex.fields.filter(field => declaredFields.has(field.name)), values, action === 'create');
  let ref: EntityRefDraft;
  if (node === undefined) {
    const key = Object.fromEntries(vertex.key.map((name) => [name, values[name]])) as Record<string, KeyValueDraft>;
    const keyEdges = args.keyEdges === undefined ? undefined : await resolveAuthoredKeyEdges(tx, contract, manifest, declaration, vertex, args.keyEdges, delegated ? identity.uid : undefined);
    ref = { kind, key, ...(keyEdges === undefined ? {} : { keyEdges }) };
    await authorize();
    const made = await createAuthoredIdentity(tx, contract, ref, declaration.uidBirth === 'random');
    if (!made.created && (delegated || !made.revived)) throw new AuthoredRefusal(409, 'key: an entity with these key values already exists');
    ref = { ...ref, uid: made.uid };
    node = { node_id: made.nodeId, uid: made.uid, key, removed: false };
    all.push(node.uid);
  } else {
    for (const name of vertex.key) if (name in values && JSON.stringify(values[name]) !== JSON.stringify(node.key[name])) throw new AuthoredRefusal(400, `field ${JSON.stringify(name)}: an identity key cannot be edited`);
    const current = await view(node);
    if (args.ifRevision !== undefined) {
      const rows = await history(node);
      const baseline = rows.find((row) => String(row.recordedSequence) === args.ifRevision);
      if (baseline === undefined) throw new AuthoredRefusal(412, `revision ${JSON.stringify(args.ifRevision)}: no such revision for this entity`);
      for (const field of Object.keys(values).sort(byCodePoint)) {
        if (vertex.key.includes(field)) continue;
        const newer = rows.filter((row) => row.property === field && row.recordedSequence > baseline.recordedSequence);
        if (newer.length > 0) {
          const author = newer.at(-1)!.author;
          throw new AuthoredRefusal(412, `field ${JSON.stringify(field)}: changed since revision ${args.ifRevision}; current value ${JSON.stringify(current.values[field])}; changed by ${JSON.stringify(author)}`, { field, current: current.values[field], author });
        }
      }
    }
    ref = vertex.keyEdges?.length ? await storedReference(tx, contract, { kind, key: {}, uid: node.uid }) : { kind, key: node.key, uid: node.uid };
  }
  const opinionValues = Object.fromEntries(Object.entries(values).filter(([name]) => !vertex.key.includes(name)));
  if (action !== 'create') await authorize();
  await publishGraphDrafts(tx, contract, { vertices: [{ ...ref, values: opinionValues, selectedFields: Object.keys(opinionValues), producer, producerVersion: '1' }],
    edges: link?.(ref).map(edge => ({ ...edge, producer, producerVersion: '1' })),
    removals: [],
  }, 1);
  return { ...result, entity: await view(node) };
  });
}
