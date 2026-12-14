import type { DelegatedAttribution } from '../delegated-access.js';
/** Manifest-driven authoring of graph entities; all mutations go through the graph writer. */
import { randomBirthUid } from './uid.js';
import type { WriteCapability } from './write.js';
import type { OuterTransaction } from '../adapters/database-owner.js';
import { endpointKindNames, graphContractVersion, hasExactKey, type EdgeDraft, type EntityRefDraft, type FieldContract, type GraphContract, type KeyValueDraft, type VertexContract } from '../graph/contract.js';
import { acquireGraphWriteLock, bindWriteCapability, ensureVertex, publishGraphDrafts, removeEntity, requireWriteCapability, SourceScopeRefusal, UidBirthCollision, writeAssertions } from '../graph/write.js';
import { withAssertionContract } from './system-contract.js';
import { graphContractOf } from '../fill/stages/plugin-contract.js';
import { writeContractOf } from './graph-writes.js';
import { isPersonAuthored, type KindsManifest } from '../product/manifest/kinds.js';
import { withSpan } from '../obs/trace.js';
import { byCodePoint } from '../model/order.js';
import { activeExistenceSql, assertionRevision, loadAssertions, loadAssertionsBatch, type StoredAssertion } from './assertion-read.js';
import { activateGraphProducer, producerIdentityOf, requirePublicationBinding, type ProducerBinding } from './producer-binding.js';
import { selectAssertions } from './assertion-selection.js';
import { catalogueRequests, parseRequest } from './door-contract.js';
import { fieldPath, fits, GraphRefusal, validateFields } from './validation.js';
import { entityId, EntityIdRefusal, resolveEntityId } from './entity-id.js';
import { creatingOperationOf, personWordsOf, requestBytes, type PersonRequest, RequestRefusal } from './person-request.js';
import { readPublishedManifestWithRevision } from './manifest-publication.js';

export type AuthoredAction = 'list' | 'read' | 'create' | 'edit' | 'delete' | 'schema';
export interface AuthoredLink {
  readonly edge: string;
  readonly target: string;
  readonly side?: 'from' | 'to';
  readonly discriminator?: string;
  readonly values?: Readonly<Record<string, unknown>>;
}
export interface AuthoredArguments {
  readonly uid?: string;
  readonly values?: Readonly<Record<string, unknown>>;
  readonly keyEdges?: Readonly<Record<string, string>>;
  readonly links?: readonly AuthoredLink[];
  readonly catalogueRevision?: string;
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

export function requireAuthoredRevision(expected: string, current: string | undefined): void {
  if (expected === current) return;
  const refusal = new GraphRefusal('/catalogueRevision', 'the current published catalogue revision', expected, 'CONTRACT_CONFLICT');
  throw new AuthoredRefusal(412, refusal.message, undefined, refusal);
}

/** Fence a prepared write against catalogue publication until the transaction commits. */
export async function fenceAuthoredCatalogue(tx: OuterTransaction, revision: string, cache: Map<string, KindsManifest>): Promise<void> {
  await acquireGraphWriteLock(tx);
  requireAuthoredRevision(revision, (await readPublishedManifestWithRevision(tx, {}, cache))?.revision);
}

const UID_BIRTH_ATTEMPTS = 4;

async function createAuthoredIdentity(tx: OuterTransaction, contract: GraphContract, draft: EntityRefDraft, random: boolean) {
  if (!random) return await ensureVertex(tx, contract, draft, 1);
  for (let attempt = 1; ; attempt++) {
    try {
      return await ensureVertex(tx, contract, { ...draft, uid: randomBirthUid() }, 1, 'birth');
    } catch (error) {
      if (!(error instanceof UidBirthCollision)) throw error;
      if (attempt === UID_BIRTH_ATTEMPTS) throw new AuthoredRefusal(409, `uid: could not allocate an unused identity after ${attempt} attempts (${error.message})`);
    }
  }
}

async function resolveAuthoredKeyEdges(tx: OuterTransaction, contract: GraphContract, vertex: VertexContract, named: Readonly<Record<string, string>>) {
  return Object.fromEntries(await Promise.all((vertex.keyEdges ?? []).map(async role => {
    const uid = named[role.role]!;
    const edge = contract.edge.find(held => held.name === role.edge)!;
    const permittedKinds = endpointKindNames(role.direction === 'from' ? edge.to : edge.from, contract.vertex);
    const parent = (await withSpan('graph.authored.keyParent', { 'authored.role': role.role }, () => tx.query<{ kind: string }>(
      `SELECT k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id
       WHERE n.uid=$1::uuid AND n.context_id=1 AND k.name=ANY($2::text[]) AND graph_vertex_active(n.id,k.name,1)`,
      [uid, permittedKinds],
    ))).rows[0];
    if (parent === undefined) {
      const refusal = new GraphRefusal(fieldPath('/keyEdges', role.role), 'an active parent of a declared endpoint kind', uid);
      throw new AuthoredRefusal(404, refusal.message, undefined, refusal);
    }
    return [role.role, { kind: parent.kind, uid, key: {} } satisfies EntityRefDraft] as const;
  })));
}

async function resolveAuthoredLinks(tx: OuterTransaction, contract: GraphContract, kind: string, links: readonly AuthoredLink[] | undefined) {
  const prepared = (links ?? []).map((link, index) => {
    const path = fieldPath('/links', String(index));
    const edge = contract.edge.find(held => held.name === link.edge);
    if (edge === undefined || edge.capability === 'system' || edge.reservedCapability === true || edge.requiresWorkOrderOverride === true || edge.queueOwned === true) {
      const refusal = new GraphRefusal(fieldPath(path, 'edge'), 'a declared catalog edge', link.edge);
      throw new AuthoredRefusal(400, refusal.message, undefined, refusal);
    }
    const side = link.side ?? 'from';
    const ownEnds = endpointKindNames(side === 'from' ? edge.from : edge.to, contract.vertex);
    if (!ownEnds.includes(kind)) {
      const refusal = new GraphRefusal(fieldPath(path, 'side'), 'an edge end that admits ' + JSON.stringify(kind), side, 'END_KIND_INVALID');
      throw new AuthoredRefusal(400, refusal.message, undefined, refusal);
    }
    if (edge.repeats && link.discriminator === undefined) {
      const refusal = new GraphRefusal(fieldPath(path, 'discriminator'), 'a discriminator for a repeating edge', link.discriminator ?? null);
      throw new AuthoredRefusal(400, refusal.message, undefined, refusal);
    }
    if (link.discriminator !== undefined && !edge.repeats) {
      const refusal = new GraphRefusal(fieldPath(path, 'discriminator'), 'no discriminator on a non-repeating edge', link.discriminator);
      throw new AuthoredRefusal(400, refusal.message, undefined, refusal);
    }
    if (link.values !== undefined) {
      try { validateFields(edge.fields, link.values, fieldPath(path, 'values')); }
      catch (error) {
        if (error instanceof GraphRefusal) throw new AuthoredRefusal(400, error.message, undefined, error);
        throw error;
      }
    }
    const targetKinds = endpointKindNames(side === 'from' ? edge.to : edge.from, contract.vertex);
    return { link, path, edge, side, targetKinds };
  });
  if (prepared.length === 0) return [];
  const targets = await withSpan('graph.authored.linkTargets', {}, () => tx.query<{ uid: string; kind: string }>(
    `SELECT n.uid::text AS uid, k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id
     WHERE n.uid=ANY($1::uuid[]) AND n.context_id=1 AND graph_vertex_active(n.id,k.name,1)`,
    [prepared.map(item => item.link.target)],
  ));
  const byUid = new Map(targets.rows.map(target => [target.uid, target.kind]));
  return prepared.map(({ link, path, edge, side, targetKinds }) => {
    const target = byUid.get(link.target);
    if (target === undefined || !targetKinds.includes(target)) {
      const refusal = new GraphRefusal(fieldPath(path, 'target'), 'an active entity of a declared endpoint kind', link.target, 'TARGET_MISSING');
      throw new AuthoredRefusal(404, refusal.message, undefined, refusal);
    }
    return {
      edge, side, target: { kind: target, uid: link.target, key: {} },
      ...(link.discriminator === undefined ? {} : { discriminator: link.discriminator }),
      ...(link.values === undefined ? {} : { values: link.values }),
    };
  });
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

export async function authoredEntity(tx: OuterTransaction, manifest: KindsManifest, prefix: string, person: ProducerBinding | undefined, action: AuthoredAction, kind: string, args: AuthoredArguments = {}, link?: (entity: EntityRefDraft) => readonly Omit<EdgeDraft, 'producer' | 'producerVersion'>[], delegation?: DelegatedAttribution): Promise<AuthoredResult> {
  return await withSpan('graph.authored', { 'authored.action': action, 'authored.kind': kind }, async () => {
  const declaration = manifest.kinds.get(kind);
  if (!isPersonAuthored(declaration)) throw new AuthoredRefusal(400, `kind ${JSON.stringify(kind)}: this product does not let a person author it`);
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
  const identity = person === undefined ? undefined : producerIdentityOf(person);
  let admitted: WriteCapability | undefined;
  if (action !== 'list' && action !== 'read') {
    if (person !== undefined) {
      requirePublicationBinding(tx, graphContractOf(manifest), person, 1);
      if (identity?.kind !== 'person') throw new AuthoredRefusal(403, 'authored writes require a person principal');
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
    const fields: Record<string, string> = {};
    if (args.words !== undefined) {
      // The request's bytes are kept exactly. Refuse values PostgreSQL text cannot carry.
      try { requestBytes(args.words); } catch (error) { if (error instanceof RequestRefusal) throw new AuthoredRefusal(400, error.reason); throw error; }
      fields['words'] = args.words;
    }
    if (delegation !== undefined) fields['delegation'] = JSON.stringify(delegation);
    const properties = Object.keys(fields);
    const permissions = [...admitted.permissions];
    if (properties.length > 0) permissions.push({ kind: 'system.operation', properties, assert: true, retractOwn: false });
    if (delegation !== undefined && (action === 'create' || action === 'delete')) {
      // Each operation may change the existence of the child's identity edges.
      // Retraction still applies only to streams owned by the bound source.
      for (const role of vertex!.keyEdges ?? []) {
        permissions.push({ kind: role.edge, properties: ['$exists'], assert: action === 'create', retractOwn: action === 'delete' });
      }
    }
    if (delegation !== undefined && (action === 'create' || action === 'edit')) {
      // A delegated authored write links through the declared edges of the kind it was granted; the target is read only.
      for (const link of resolvedLinks) permissions.push({ kind: link.edge.name, properties: ['$exists', ...Object.keys(link.values ?? {})], assert: true, retractOwn: false });
    }
    bindWriteCapability(tx, { ...admitted, permissions });
    if (properties.length > 0) {
      const operation = await tx.query<{ id: string }>('SELECT id::text AS id FROM node WHERE uid=$1::uuid', [admitted.operationUid]);
      await writeAssertions(tx, contract, Object.entries(fields).map(([property, value]) => ({
        sort: 'vertex', kind: 'system.operation', subjectId: operation.rows[0]!.id, property, operation: 'assert', value,
      })));
    }
    });
  }
  // Check revisions and abbreviate a newly allocated UID against identities visible under the writer's lock.
  if (action !== 'list' && action !== 'read') await acquireGraphWriteLock(tx);
  const now = new Date().toISOString();
  const active = activeExistenceSql('vertex', 'survivor', [kind], { validAt: now, recordedAt: now, contexts: [1], projectMergedSubjects: true });
  const identities = (await tx.query<{ node_id: string; canonical_id: string; uid: string; key: Record<string, KeyValueDraft>; removed: boolean }>(
    `SELECT n.id::text AS node_id, survivor.id::text AS canonical_id, n.uid::text AS uid, n.key, NOT ${active} AS removed
     FROM node n JOIN entity e ON e.id=n.entity_id
     JOIN node survivor ON survivor.id=graph_merge_target(n.id,1,$2::timestamptz,$2::timestamptz)
     WHERE e.name=$1 AND n.context_id=1 ORDER BY n.uid${action === 'edit' || action === 'delete' ? ' FOR UPDATE OF n' : ''}`, [kind, now],
  )).rows;
  const all = identities.map((node) => node.uid);
  const nodes = identities.filter(node => !node.removed && node.node_id === node.canonical_id);
  const merged = new Set(identities.filter(node => node.node_id !== node.canonical_id).map(node => node.canonical_id));
  const canonical = (node: typeof nodes[number]) => identities.find(held => held.node_id === node.canonical_id) ?? node;
  async function history(node: typeof nodes[number]): Promise<StoredAssertion[]> {
    return await withSpan('graph.authored.history', {}, async () => {
      const properties = ['$exists', ...vertex!.fields.map(field => field.name)];
      if (!merged.has(node.canonical_id)) return await loadAssertions(tx, 'vertex', kind, properties, [Number(node.node_id)]);
      return (await loadAssertionsBatch(tx,[{sort:'vertex',kind,properties,subjectIds:[Number(node.canonical_id)],
        keyProperties:vertex!.key}],{contexts:[1],projectMergedSubjects:true,currentStatement:true}))[0]!;
    });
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
      return { ...result, entity: await view(canonical(node), assertions), ...(words.request === undefined ? {} : { request: words.request }), ...(words.clarifications.length === 0 ? {} : { clarifications: words.clarifications }) };
    }
  }
  const addressOf = (held: typeof nodes[number]): EntityRefDraft => ({
    kind, uid: held.uid, key: (vertex.keyEdges?.length ?? 0) === 0 && hasExactKey(vertex.key, held.key) ? held.key : {},
  });
  if (action === 'delete') {
    const held = canonical(node!);
    const rows = await history(held);
    const entity = await view(held, rows);
    if (args.ifRevision !== undefined) {
      const baseline = rows.find((row) => String(row.recordedSequence) === args.ifRevision);
      if (baseline === undefined) throw new AuthoredRefusal(412, `revision ${JSON.stringify(args.ifRevision)}: no such revision for this entity`);
      if (entity.revision !== args.ifRevision) throw new AuthoredRefusal(412, `entity changed since revision ${args.ifRevision}; current revision ${entity.revision}`);
    }
    await authorize();
    try { await removeEntity(tx, contract, { ...addressOf(held), producer }, 1); }
    catch (error) {
      if (delegation !== undefined && error instanceof SourceScopeRefusal) {
        throw new AuthoredRefusal(403, 'Retirement would change a kind outside the delegated grant.');
      }
      throw error;
    }
    if (delegation !== undefined) {
      const remaining = await tx.query<{ active: boolean }>('SELECT graph_vertex_active($1::bigint, $2, 1) AS active', [held.node_id, kind]);
      if (remaining.rows[0]?.active === true) throw new AuthoredRefusal(403, 'An independent source still asserts this entity’s existence.');
    }
    return { ...result, entity };
  }
  const values = args.values ?? {};
  const declaredFields = new Set(declaration.fields?.map(field => field.name) ?? []);
  validate(vertex.fields.filter(field => declaredFields.has(field.name)), values, action === 'create');
  const resolvedLinks = action === 'create' || action === 'edit' ? await resolveAuthoredLinks(tx, contract, kind, args.links) : [];
  let address: EntityRefDraft;
  if (node === undefined) {
    const key = Object.fromEntries(vertex.key.map((name) => [name, values[name]])) as Record<string, KeyValueDraft>;
    const keyEdges = args.keyEdges === undefined ? undefined : await resolveAuthoredKeyEdges(tx, contract, vertex, args.keyEdges);
    const draft = { kind, key, ...(keyEdges === undefined ? {} : { keyEdges }) };
    await authorize();
    const made = await createAuthoredIdentity(tx, contract, draft, declaration.uidBirth === 'random');
    if (!made.created && !made.revived) throw new AuthoredRefusal(409, 'key: an entity with these key values already exists');
    node = { node_id: made.nodeId, canonical_id: made.nodeId, uid: made.uid, key, removed: false };
    all.push(node.uid);
    address = { ...draft, uid: made.uid };
  } else {
    const current = await view(canonical(node));
    for (const name of vertex.key) if (name in values && JSON.stringify(values[name]) !== JSON.stringify(current.values[name])) throw new AuthoredRefusal(400, `field ${JSON.stringify(name)}: an identity key cannot be edited`);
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
    address = addressOf(node);
  }
  const opinionValues = Object.fromEntries(Object.entries(values).filter(([name]) => !vertex.key.includes(name)));
  if (action !== 'create') await authorize();
  const linked = [...(link?.(address) ?? []), ...resolvedLinks.map(({ edge, side, target, discriminator, values }) => ({
    kind: edge.name,
    from: side === 'from' ? address : target,
    to: side === 'from' ? target : address,
    ...(discriminator === undefined ? {} : { discriminator }),
    ...(values === undefined ? {} : { values }),
  }))];
  await publishGraphDrafts(tx, contract, { vertices: [{ ...address, values: opinionValues, selectedFields: Object.keys(opinionValues), producer, producerVersion: '1' }],
    edges: linked.map(edge => ({ ...edge, producer, producerVersion: '1' })),
    removals: [],
  }, 1);
  return { ...result, entity: await view(canonical(node)) };
  });
}
