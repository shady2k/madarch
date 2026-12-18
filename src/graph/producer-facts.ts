/** A producer's active typed assertions for SDK reconciliation (0039 item 18). */
import { SQL_TRANSACTION_KINDS } from '../sql-driver.js';
import type { SqlExecutor } from '../sql-driver.js';
import type { DatabaseOwner } from '../adapters/database-owner.js';
import type { GraphContract } from './contract.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import type { PluginEntityRef, PluginVertexResult, PluginEdgeResult, PluginEdgeRange, PluginEvidence, PluginKeyValues, PluginSubjectRevision, PluginReconciliationCoverage } from '../plugin/protocol.js';
import { evidenceSupportRoles } from './evidence-support.js';
import { readEvidenceStates } from './evidence-read.js';
import { withAssertionContract } from './system-contract.js';
import { canonicalKey, edgeInPartitionRange, edgePositionDiscriminator } from '../plugin/results.js';
import { canonicalAssertionValue } from './assertion-selection.js';
import { withSpan } from '../obs/trace.js';
import { loadAssertionsBatch, type StoredAssertion } from './assertion-read.js';
import { referencesByKind, sdkReference } from './plugin-turns.js';

/** A stored row as the identity statement names it: the sort decides which table holds it, and the kind its name. */
type IdentityRow = {
  readonly sort: 'vertex' | 'edge';
  readonly name: string;
  readonly id: number;
  readonly uid: string;
  readonly key?: PluginKeyValues;
  readonly from_node?: number;
  readonly to_node?: number;
  readonly discriminator?: string;
};
type HeldFact = { sort: IdentityRow['sort']; name: string; row: IdentityRow; own: StoredAssertion[]; link?: StoredAssertion['firstEvidenceLink'] };
type VertexIdentity = { readonly id: number | string; readonly uid: string; readonly kind: string; readonly key: Record<string, unknown> };

/** The sequence one subject holds in the source's stream: its id and the last recorded sequence of that statement. */
type SubjectSequence = { readonly id: number; readonly recordedSequence: string };

/**
 * The last recorded sequence of the source's stream for each candidate subject (0039 item 24, clarification of
 * 2026-11-18): the read a reconcile batch is decided from states it, and a retraction is a statement of the stream too, so
 * a withdrawn subject has a sequence and a later assertion of the same subject is planned from it.
 */
async function sourceSubjectSequences(tx: SqlExecutor, sourceUid: string, sort: IdentityRow['sort'], ids: readonly number[]): Promise<SubjectSequence[]> {
  if (ids.length === 0) return [];
  return await withSpan('graph.producer-facts.sequences', {}, async () => {
    const vertex = sort === 'vertex';
    const id = vertex ? 'attachment.to_node' : 'subject.edge_id';
    const subject = vertex ? `JOIN assertion_vertex_subject subject ON subject.assertion_id=a.assertion_id
      JOIN edge attachment ON attachment.id=subject.subject_edge_id`
      : 'JOIN assertion_edge_subject subject ON subject.assertion_id=a.assertion_id';
    return (await tx.query<SubjectSequence>(`SELECT ${id} AS id,max(a.recorded_sequence)::text AS "recordedSequence" FROM assertion a
      JOIN edge source ON source.from_node=a.assertion_id
      JOIN entity source_kind ON source_kind.id=source.entity_id AND source_kind.name='system.assertion-source' AND source_kind.sort='edge'
      JOIN node source_node ON source_node.id=source.to_node
      ${subject}
      WHERE source_node.uid::text=$1 AND ${id}=ANY($2::bigint[])
      GROUP BY ${id}`, [sourceUid, ids])).rows;
  });
}

export interface OwnedEdgePair {
  readonly kind: string;
  readonly from: string;
  readonly to: string;
  readonly partitionBy?: 'from' | 'to';
}

export function matchingEdgePair(pairs: readonly OwnedEdgePair[], edge: { readonly kind: string; readonly from: { readonly kind: string }; readonly to: { readonly kind: string } }): OwnedEdgePair | undefined {
  return pairs.find(pair => pair.kind === edge.kind && pair.from === edge.from.kind && pair.to === edge.to.kind);
}

/** An explicit file end anchors scope. Other outputs keep the matching-kind rule. */
export function reconciliationEndpoint<T extends { readonly kind: string }>(kind: string, from: T, to: T, partitionBy?: OwnedEdgePair['partitionBy']): T {
  return (partitionBy ?? (from.kind === kind ? 'from' : 'to')) === 'from' ? from : to;
}

/** The argument is the host-issued source uid, never a producer display name. */
/**
 * Identify which external immutable evidence targets cited by a producer's prior facts no longer have active
 * support in the graph (for example, a retired repository snapshot left behind when transitioning an older graph).
 */
interface StoredNodeIdentity {
  readonly id: string;
  readonly uid: string;
}

function entityRefKey(ref: PluginEntityRef): string {
  return canonicalAssertionValue({ kind: ref.kind, key: ref.key, keyEdges: ref.keyEdges ?? {} });
}

async function resolveStoredNodeIdentities(
  tx: SqlExecutor,
  contract: GraphContract,
  refs: readonly PluginEntityRef[],
): Promise<Map<string, StoredNodeIdentity>> {
  const resolved = new Map<string, StoredNodeIdentity>();
  if (refs.length === 0) return resolved;

  type RefNode = {
    readonly cacheKey: string;
    readonly ref: PluginEntityRef;
    readonly roles: readonly { readonly role: string; readonly edge: string; readonly direction: 'from' | 'to' }[];
    readonly depth: number;
  };

  const nodes = new Map<string, RefNode>();
  const visiting = new Set<string>();
  const vertexByName = new Map(contract.vertex.map(vertex => [vertex.name, vertex]));

  const register = (ref: PluginEntityRef): number => {
    const cacheKey = entityRefKey(ref);
    const existing = nodes.get(cacheKey);
    if (existing !== undefined) return existing.depth;
    if (visiting.has(cacheKey)) return -1;
    const vertex = vertexByName.get(ref.kind);
    if (vertex === undefined) return -1;
    const roles = vertex.keyEdges ?? [];
    const providedRoles = Object.keys(ref.keyEdges ?? {});
    if (providedRoles.some(role => !roles.some(item => item.role === role))) return -1;
    visiting.add(cacheKey);
    let maxParentDepth = -1;
    let valid = true;
    for (const role of roles) {
      const parent = ref.keyEdges?.[role.role];
      if (parent === undefined) { valid = false; break; }
      const parentDepth = register(parent);
      if (parentDepth < 0) { valid = false; break; }
      if (parentDepth > maxParentDepth) maxParentDepth = parentDepth;
    }
    visiting.delete(cacheKey);
    const depth = !valid ? -1 : roles.length === 0 ? 0 : maxParentDepth + 1;
    nodes.set(cacheKey, { cacheKey, ref, roles, depth });
    return depth;
  };

  for (const ref of refs) register(ref);

  const byDepth = new Map<number, RefNode[]>();
  let maxDepth = -1;
  for (const entry of nodes.values()) {
    if (entry.depth < 0) continue;
    const group = byDepth.get(entry.depth);
    if (group === undefined) byDepth.set(entry.depth, [entry]);
    else group.push(entry);
    if (entry.depth > maxDepth) maxDepth = entry.depth;
  }

  const zeroLevel = byDepth.get(0) ?? [];
  if (zeroLevel.length > 0) {
    const rows = await withSpan('graph.producer-facts.resolve-nodes', { depth: 0 }, async () => (await tx.query<{
      ref_index: number;
      id: string;
      uid: string;
    }>(`
      WITH wanted AS (
        SELECT x.ref_index, x.kind, x.key
        FROM jsonb_to_recordset($1::jsonb) x(ref_index int, kind text, key jsonb)
      )
      SELECT w.ref_index, n.id::text AS id, n.uid::text AS uid
      FROM wanted w
      JOIN entity k ON k.name = w.kind AND k.sort = 'node'
      JOIN node n ON n.entity_id = k.id
        AND jsonb_hash_extended(n.key, 0) = jsonb_hash_extended(w.key, 0)
        AND n.key = w.key
    `, [JSON.stringify(zeroLevel.map((entry, refIndex) => ({
      ref_index: refIndex,
      kind: entry.ref.kind,
      key: entry.ref.key,
    })))])).rows);
    for (const row of rows) {
      const entry = zeroLevel[row.ref_index]!;
      if (!resolved.has(entry.cacheKey)) resolved.set(entry.cacheKey, { id: row.id, uid: row.uid });
    }
  }

  for (let depth = 1; depth <= maxDepth; depth += 1) {
    const level = (byDepth.get(depth) ?? []).filter(entry =>
      entry.roles.every(role => resolved.has(entityRefKey(entry.ref.keyEdges![role.role]!))),
    );
    if (level.length === 0) break;
    const refInputs = level.map((entry, refIndex) => ({
      ref_index: refIndex,
      kind: entry.ref.kind,
      key: entry.ref.key,
      role_count: entry.roles.length,
    }));
    const linkInputs = level.flatMap((entry, refIndex) =>
      entry.roles.map((role, linkIndex) => ({
        ref_index: refIndex,
        link_index: linkIndex,
        edge: role.edge,
        direction: role.direction,
        parent_id: resolved.get(entityRefKey(entry.ref.keyEdges![role.role]!))!.id,
      })),
    );
    const rows = await withSpan('graph.producer-facts.resolve-nodes', { depth }, async () => (await tx.query<{
      ref_index: number;
      id: string;
      uid: string;
    }>(`
      WITH wanted AS (
        SELECT x.ref_index, x.kind, x.key, x.role_count
        FROM jsonb_to_recordset($1::jsonb) x(ref_index int, kind text, key jsonb, role_count int)
      ),
      wanted_links AS (
        SELECT x.ref_index, x.link_index, x.edge, x.direction, x.parent_id
        FROM jsonb_to_recordset($2::jsonb) x(ref_index int, link_index int, edge text, direction text, parent_id bigint)
      ),
      candidates AS (
        SELECT w.ref_index, w.role_count, n.id, n.uid
        FROM wanted w
        JOIN entity k ON k.name = w.kind AND k.sort = 'node'
        JOIN node n ON n.entity_id = k.id
          AND jsonb_hash_extended(n.key, 0) = jsonb_hash_extended(w.key, 0)
          AND n.key = w.key
      ),
      matched_links AS (
        SELECT c.ref_index, c.id, c.uid, c.role_count, wl.link_index
        FROM candidates c
        JOIN wanted_links wl ON wl.ref_index = c.ref_index AND wl.direction = 'from'
        JOIN entity ek ON ek.name = wl.edge AND ek.sort = 'edge'
        WHERE EXISTS (SELECT 1 FROM edge e WHERE e.entity_id = ek.id AND e.from_node = c.id AND e.to_node = wl.parent_id)
        UNION ALL
        SELECT c.ref_index, c.id, c.uid, c.role_count, wl.link_index
        FROM candidates c
        JOIN wanted_links wl ON wl.ref_index = c.ref_index AND wl.direction = 'to'
        JOIN entity ek ON ek.name = wl.edge AND ek.sort = 'edge'
        WHERE EXISTS (SELECT 1 FROM edge e WHERE e.entity_id = ek.id AND e.to_node = c.id AND e.from_node = wl.parent_id)
      )
      SELECT m.ref_index, m.id::text AS id, m.uid::text AS uid
      FROM matched_links m
      GROUP BY m.ref_index, m.id, m.uid, m.role_count
      HAVING count(DISTINCT m.link_index) = m.role_count
    `, [JSON.stringify(refInputs), JSON.stringify(linkInputs)])).rows);
    for (const row of rows) {
      const entry = level[row.ref_index]!;
      if (!resolved.has(entry.cacheKey)) resolved.set(entry.cacheKey, { id: row.id, uid: row.uid });
    }
  }

  return resolved;
}

export type EvidenceSupportCandidate = PluginEntityRef | { readonly target: PluginEntityRef; readonly source?: PluginEntityRef };

export async function unsupportedEvidenceTargets(
  owner: DatabaseOwner,
  contract: GraphContract,
  bindings: KindsManifest['semanticBindings'],
  targets: readonly EvidenceSupportCandidate[],
): Promise<EvidenceSupportCandidate[]> {
  if (targets.length === 0) return [];
  const supportRoles = evidenceSupportRoles(bindings);
  if (supportRoles === undefined) return [];
  const normalized = targets.map(entry => 'target' in entry ? entry : { target: entry });
  const unique = new Map<string, { readonly target: PluginEntityRef; readonly source?: PluginEntityRef }>();
  for (const item of normalized) {
    const target: PluginEntityRef = {
      kind: item.target.kind,
      key: item.target.key,
      ...(item.target.keyEdges === undefined ? {} : { keyEdges: item.target.keyEdges }),
    };
    const source = item.source === undefined ? undefined : {
      kind: item.source.kind,
      key: item.source.key,
      ...(item.source.keyEdges === undefined ? {} : { keyEdges: item.source.keyEdges }),
    };
    const key = canonicalAssertionValue({ target, ...(source === undefined ? {} : { source }) });
    unique.set(key, { target, ...(source === undefined ? {} : { source }) });
  }
  return await withSpan('graph.producer-facts.unsupported-evidence', {}, async () => await owner.transaction('snapshot', async tx => {
    const now = new Date((await tx.query<{ now: string | Date }>('SELECT transaction_timestamp() AS now')).rows[0]!.now).toISOString();
    const selector = { validAt: now, recordedAt: now, contexts: [1] };
    const entries = [...unique.values()];
    const resolvedNodes = await resolveStoredNodeIdentities(tx, contract, [
      ...entries.map(item => item.target),
      ...entries.flatMap(item => item.source === undefined ? [] : [item.source]),
    ]);
    const withSource = entries.filter((item): item is { readonly target: PluginEntityRef; readonly source: PluginEntityRef } => item.source !== undefined);
    const supportEdgeByPair = new Map<string, string>();
    if (withSource.length > 0) {
      const here = supportRoles.direction === 'from' ? 'from_node' : 'to_node';
      const there = supportRoles.direction === 'from' ? 'to_node' : 'from_node';
      const pairInputs: { pair_index: number; target_id: string; source_id: string }[] = [];
      for (const [index, item] of withSource.entries()) {
        const targetNode = resolvedNodes.get(entityRefKey(item.target));
        const sourceNode = resolvedNodes.get(entityRefKey(item.source));
        if (targetNode === undefined || sourceNode === undefined) continue;
        pairInputs.push({ pair_index: index, target_id: targetNode.id, source_id: sourceNode.id });
      }
      if (pairInputs.length > 0) {
        const edgeRows = (await tx.query<{ pair_index: number; edge_id: string }>(`
          WITH wanted AS (
            SELECT x.pair_index, x.target_id, x.source_id
            FROM jsonb_to_recordset($1::jsonb) x(pair_index int, target_id bigint, source_id bigint)
          )
          SELECT w.pair_index, e.id::text AS edge_id
          FROM wanted w
          JOIN entity ek ON ek.name = $2 AND ek.sort = 'edge'
          JOIN edge e ON e.entity_id = ek.id AND e.${here} = w.target_id AND e.${there} = w.source_id
        `, [JSON.stringify(pairInputs), supportRoles.edgeKind])).rows;
        for (const row of edgeRows) {
          const item = withSource[row.pair_index]!;
          const pairKey = canonicalAssertionValue({ target: item.target, source: item.source });
          supportEdgeByPair.set(pairKey, row.edge_id);
        }
      }
    }
    const evidenceContract = withAssertionContract(contract);
    const checkList: { entryIndex: number; targetUid: string; supportEdgeId?: string }[] = [];
    for (const [entryIndex, item] of entries.entries()) {
      const targetNode = resolvedNodes.get(entityRefKey(item.target));
      if (targetNode === undefined) continue;
      if (item.source !== undefined) {
        const pairKey = canonicalAssertionValue({ target: item.target, source: item.source });
        const supportEdgeId = supportEdgeByPair.get(pairKey);
        if (supportEdgeId === undefined) continue;
        checkList.push({ entryIndex, targetUid: targetNode.uid, supportEdgeId });
      } else {
        checkList.push({ entryIndex, targetUid: targetNode.uid });
      }
    }
    const states = checkList.length === 0 ? [] : await readEvidenceStates(
      tx,
      evidenceContract,
      checkList.map(item => ({ targetUid: item.targetUid, locator: null, assertion: { operation: 'assert', validTo: null }, ...(item.supportEdgeId === undefined ? {} : { supportEdgeId: item.supportEdgeId }) })),
      selector,
      supportRoles,
    );
    const supportedEntries = new Set<number>();
    for (const [index, item] of checkList.entries()) {
      if (states[index]?.currentApplicability === 'current') supportedEntries.add(item.entryIndex);
    }
    const unsupported: EvidenceSupportCandidate[] = [];
    for (const [entryIndex, item] of entries.entries()) {
      if (supportedEntries.has(entryIndex)) continue;
      unsupported.push(item.source === undefined ? item.target : { target: item.target, source: item.source });
    }
    return unsupported;
  }));
}

export async function producerFacts(owner: DatabaseOwner, contract: GraphContract, sourceUid: string, kinds: readonly string[], edgeKinds: readonly string[], scope?: {
  readonly kind: string;
  readonly ownedEdges?: readonly OwnedEdgePair[];
  readonly edgeOnly?: boolean;
  readonly keys?: readonly PluginKeyValues[];
  readonly supportKeys?: boolean;
  readonly paths?: readonly string[];
  readonly edgeRange?: PluginEdgeRange;
}): Promise<{ vertices: PluginVertexResult[]; edges: PluginEdgeResult[]; revisions: PluginSubjectRevision[]; coverage: PluginReconciliationCoverage }> {
  return await withSpan('graph.producer-facts', { sourceUid }, async () => await owner.transaction(SQL_TRANSACTION_KINDS.snapshot, async tx => {
    const now = new Date((await tx.query<{ now: string | Date }>('SELECT transaction_timestamp() AS now')).rows[0]!.now).toISOString();
    const selector = { validAt: now, recordedAt: now, contexts: [1] };
    const requested = (['vertex', 'edge'] as const).flatMap(sort => (sort === 'vertex' ? kinds : edgeKinds).map(name => {
      const kind = contract[sort].find(declaration => declaration.name === name);
      if (kind === undefined) throw new Error(`${import.meta.path}:1: unknown reconciliation ${sort} kind ${name}`);
      const fields = kind.fields.filter(field => sort === 'edge' || !('key' in kind && kind.key.includes(field.name))).map(field => field.name);
      return { sort, name, fields };
    }));
    // Restrict edge identities to the line window before fetching assertions, evidence or revision streams.
    const range = scope?.edgeRange;
    const start = range?.lineOrder === true ? edgePositionDiscriminator(range.start) : undefined;
    const end = range?.lineOrder === true ? edgePositionDiscriminator(range.end) : undefined;
    let identities = requested.length === 0 ? [] : scope?.keys === undefined ? (await tx.query<IdentityRow>(
      `SELECT 'vertex' AS sort,k.name,n.id,n.key,NULL::bigint AS from_node,NULL::bigint AS to_node,NULL::text AS discriminator,n.uid
       FROM node n JOIN entity k ON k.id=n.entity_id WHERE k.name=ANY($1::text[])
       UNION ALL
       SELECT 'edge' AS sort,k.name,n.id,NULL::jsonb AS key,n.from_node,n.to_node,n.discriminator,n.uid
       FROM edge n JOIN entity k ON k.id=n.entity_id WHERE k.name=ANY($2::text[])
         AND ($3::text IS NULL OR lpad(n.discriminator,16,'0') COLLATE "C" >= $3)
         AND ($4::text IS NULL OR lpad(n.discriminator,16,'0') COLLATE "C" <= $4)
       ORDER BY uid`, [kinds, edgeKinds, start ?? null, end ?? null])).rows : (await tx.query<IdentityRow>(
      `WITH keys AS (SELECT value FROM jsonb_array_elements($4::jsonb)),
       owned_edges AS (SELECT * FROM jsonb_to_recordset($5::jsonb) AS owned(kind text, "from" text, "to" text, "partitionBy" text))
       SELECT 'vertex' AS sort,k.name,n.id,n.key,NULL::bigint AS from_node,NULL::bigint AS to_node,NULL::text AS discriminator,n.uid
       FROM node n JOIN entity k ON k.id=n.entity_id
       WHERE k.name=$3 AND k.name=ANY($1::text[])
         AND jsonb_hash_extended(n.key,0)=ANY(ARRAY(SELECT jsonb_hash_extended(value,0) FROM keys))
         AND n.key IN (SELECT value FROM keys)
       UNION ALL
       SELECT 'edge' AS sort,k.name,e.id,NULL::jsonb AS key,e.from_node,e.to_node,e.discriminator,e.uid
       FROM edge e JOIN entity k ON k.id=e.entity_id
       JOIN node f ON f.id=e.from_node JOIN entity fk ON fk.id=f.entity_id
       JOIN node t ON t.id=e.to_node JOIN entity tk ON tk.id=t.entity_id
       WHERE k.name=ANY($2::text[])
         AND ($6::text IS NULL OR lpad(e.discriminator,16,'0') COLLATE "C" >= $6)
         AND ($7::text IS NULL OR lpad(e.discriminator,16,'0') COLLATE "C" <= $7)
         AND EXISTS (SELECT 1 FROM owned_edges owned
           WHERE owned.kind=k.name AND owned."from"=fk.name AND owned."to"=tk.name
             AND (CASE WHEN COALESCE(owned."partitionBy", CASE WHEN fk.name=$3 THEN 'from' ELSE 'to' END)='from'
               THEN f.key ELSE t.key END) IN (SELECT value FROM keys))
       ORDER BY uid`, [kinds, edgeKinds, scope.kind, JSON.stringify(scope.keys), JSON.stringify(scope.ownedEdges ?? []), start ?? null, end ?? null])).rows;
    if (range !== undefined) {
      // Only same-line ties need endpoint resolution for line-ordered ranges. Older ranges order whole edge identities.
      const boundary = identities.filter(row => row.sort === 'edge' && (range.lineOrder !== true ||
        row.discriminator?.padStart(16, '0') === start || row.discriminator?.padStart(16, '0') === end));
      const ids = [...new Set(boundary.flatMap(row => [Number(row.from_node), Number(row.to_node)]))];
      const roots = new Map<string, number[]>();
      if (ids.length > 0) {
        const ends = (await tx.query<{ id: number; kind: string }>(
          'SELECT n.id,k.name AS kind FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=ANY($1::bigint[])', [ids])).rows;
        for (const { id, kind } of ends) {
          const group = roots.get(kind) ?? [];
          group.push(Number(id));
          roots.set(kind, group);
        }
      }
      const references = await referencesByKind(tx, contract, roots, selector, { stored: true });
      const refs = new Map([...references.values()].flatMap(group => [...group].map(([id, ref]) => [id, sdkReference(ref)] as const)));
      const excluded = new Set(boundary.filter(row => {
        const from = refs.get(Number(row.from_node));
        const to = refs.get(Number(row.to_node));
        if (from === undefined || to === undefined) throw new Error(`${import.meta.path}:1: reconciliation edge ${row.uid} has a missing endpoint`);
        return !edgeInPartitionRange(range, { from, to, ...(row.discriminator === undefined ? {} : { discriminator: row.discriminator }) });
      }).map(row => Number(row.id)));
      identities = identities.filter(row => row.sort !== 'edge' || !excluded.has(Number(row.id)));
    }
    const identitiesByKind = new Map<string, IdentityRow[]>();
    // `node.id` and `edge.id` are independent sequences, so one number may name both a vertex and an edge. A subject's
    // own sort decides which row answers for it: a map keyed by the bare id answers one sort with the other's row, and
    // the sequence that subject holds then names the wrong kind, the wrong ends, or no row at all (0039 item 24).
    const vertexIdentityById = new Map<number, IdentityRow>();
    const edgeIdentityById = new Map<number, IdentityRow>();
    for (const row of identities) {
      const key = `${row.sort}:${row.name}`;
      const group = identitiesByKind.get(key);
      if (group === undefined) identitiesByKind.set(key, [row]); else group.push(row);
      (row.sort === 'vertex' ? vertexIdentityById : edgeIdentityById).set(Number(row.id), row);
    }
    const identityOf = (sort: 'vertex' | 'edge', sequence: SubjectSequence): IdentityRow =>
      (sort === 'vertex' ? vertexIdentityById : edgeIdentityById).get(Number(sequence.id))!;
    async function readHeld(reads: readonly ((typeof requested)[number] & { rows: readonly IdentityRow[] })[]): Promise<HeldFact[]> {
      const held: HeldFact[] = [];
      const batches = await loadAssertionsBatch(tx, reads.map(({ sort, name, fields, rows }) => ({
        sort, kind: name, properties: ['$exists', ...fields], subjectIds: rows.map(row => Number(row.id)),
      })), { ...selector, sourceUids: [sourceUid], currentValues: true, includeEvidence: false, firstEvidenceLink: true });
      for (const [index, { sort, name, rows }] of reads.entries()) {
        const bySubject = new Map<number, StoredAssertion[]>();
        for (const assertion of batches[index]!) if (assertion.source === sourceUid && assertion.language === null && assertion.selected) {
          const group = bySubject.get(assertion.subjectId);
          if (group === undefined) bySubject.set(assertion.subjectId, [assertion]); else group.push(assertion);
        }
        for (const row of rows) {
          const own = bySubject.get(Number(row.id)) ?? [];
          if (!own.some(assertion => assertion.property === '$exists' && assertion.value === true)) continue;
          // The assertion with the lowest UID carrying evidence supplies the fact's first link.
          const origin = own.reduce<StoredAssertion | undefined>((first, assertion) =>
            assertion.firstEvidenceLink !== undefined && (first === undefined || assertion.id < first.id) ? assertion : first, undefined);
          held.push({ sort, name, row, own, link: origin?.firstEvidenceLink });
        }
      }
      return held;
    }
    const held = await readHeld(requested.map(read => ({ ...read, rows: identitiesByKind.get(`${read.sort}:${read.name}`) ?? [] })));
    const edgeSequences = await sourceSubjectSequences(tx, sourceUid, 'edge', [...edgeIdentityById.keys()]);
    const endIds = [...new Set([
      ...held.filter(item => item.sort === 'edge').flatMap(item => [Number(item.row.from_node), Number(item.row.to_node)]),
      ...edgeSequences.flatMap(sequence => { const row = identityOf('edge', sequence); return [Number(row.from_node), Number(row.to_node)]; }),
    ])];
    const ends = endIds.length === 0 ? [] : (await tx.query<VertexIdentity & { key: PluginKeyValues }>(
      'SELECT n.id,n.uid::text,k.name AS kind,n.key FROM node n JOIN entity k ON k.id=n.entity_id WHERE n.id=ANY($1::bigint[])', [endIds])).rows;
    const byEnd = new Map(ends.map(end => [Number(end.id), end]));
    const keys = scope?.keys === undefined ? undefined : new Set(scope.keys.map(canonicalKey));
    const inScope = (item: HeldFact, supportKey = false): boolean => {
      if (scope === undefined) return true;
      let end;
      let partitionBy: OwnedEdgePair['partitionBy'];
      if (item.sort === 'vertex') {
        if (item.name !== scope.kind) return false;
        end = { kind: item.name, key: item.row.key! };
      } else {
        const from = byEnd.get(Number(item.row.from_node));
        const to = byEnd.get(Number(item.row.to_node));
        if (from === undefined || to === undefined) throw new Error(`${import.meta.path}:1: reconciliation edge has a missing endpoint`);
        const pair = matchingEdgePair(scope.ownedEdges ?? [], { kind: item.name, from, to });
        if (pair === undefined) return false;
        partitionBy = pair.partitionBy;
        end = reconciliationEndpoint(scope.kind, from, to, partitionBy);
      }
      if (keys !== undefined && !supportKey && !keys.has(canonicalKey(end.key))) return false;
      const locator = item.link === undefined ? undefined : (JSON.parse(item.link.discriminator) as { locator: Record<string, unknown> }).locator;
      const path = partitionBy === undefined ? locator?.['path'] ?? end.key['path'] : end.key['path'];
      return scope.paths === undefined || (typeof path === 'string' && scope.paths.some(prefix => path === prefix || path.startsWith(prefix.endsWith('/') ? prefix : `${prefix}/`)));
    };
    const scoped = held.filter(item => inScope(item));
    const supportCandidates = new Map<number, IdentityRow>();
    const addSupport = (candidate: VertexIdentity) => {
      const id = Number(candidate.id);
      if (candidate.kind !== scope?.kind || vertexIdentityById.has(id)) return;
      supportCandidates.set(id, { sort: 'vertex', name: candidate.kind, id, uid: candidate.uid, key: candidate.key as PluginKeyValues });
    };
    if (scope?.supportKeys === true && keys !== undefined) for (const item of scoped) {
      if (item.link !== undefined) addSupport(item.link);
      if (item.sort !== 'edge') continue;
      const from = byEnd.get(Number(item.row.from_node))!;
      const to = byEnd.get(Number(item.row.to_node))!;
      if (from.kind === scope.kind && keys.has(canonicalKey(from.key))) addSupport(to);
    }
    const supportRead = requested.find(read => read.sort === 'vertex' && read.name === scope?.kind);
    // Witnesses already carry the target identity. Only their assertions need a second batch.
    const support = supportRead === undefined || supportCandidates.size === 0 ? [] :
      (await readHeld([{ ...supportRead, rows: [...supportCandidates.values()] }])).filter(item => inScope(item, true));
    for (const item of support) vertexIdentityById.set(Number(item.row.id), item.row);
    // All vertices of a keyed read have the same kind. Merge them back into the original UID order.
    const selected = support.length === 0 ? scoped : [
      ...[...scoped.filter(item => item.sort === 'vertex'), ...support].sort((a, b) => a.row.uid < b.row.uid ? -1 : a.row.uid > b.row.uid ? 1 : 0),
      ...scoped.filter(item => item.sort === 'edge'),
    ];
    // The sequences the answer names are the subjects the read covers (0039 item 24): everything the answer returns — the
    // unit kind inside the read's keys, and an own-kind support the read resolved — plus a subject the scope admits
    // though nothing of it stands, so a later assertion of it is planned from the retraction its stream carries. A
    // subject outside the read's scope is its own business: answering it would grow every answer by a partition the read
    // never touched.
    const returned = new Set(selected.map(item => `${item.sort}:${Number(item.row.id)}`));
    const subjectInScope = (sequence: SubjectSequence, sort: 'vertex' | 'edge'): boolean => {
      const row = identityOf(sort, sequence);
      return returned.has(`${sort}:${Number(sequence.id)}`) || inScope({ sort, name: row.name, row, own: [] });
    };
    const vertexSequences = await sourceSubjectSequences(tx, sourceUid, 'vertex', [...vertexIdentityById.keys()]);
    const coveredSequences = { vertices: vertexSequences.filter(sequence => subjectInScope(sequence, 'vertex')), edges: edgeSequences.filter(sequence => subjectInScope(sequence, 'edge')) };
    const idsByKind = new Map<string, Set<number>>();
    const need = (kind: string, id: number): void => {
      let ids = idsByKind.get(kind);
      if (ids === undefined) { ids = new Set(); idsByKind.set(kind, ids); }
      ids.add(id);
    };
    for (const item of selected) {
      if (item.sort === 'vertex') need(item.name, Number(item.row.id));
      else for (const id of [Number(item.row.from_node), Number(item.row.to_node)]) {
        const end = byEnd.get(id);
        if (end === undefined) throw new Error(`${import.meta.path}:1: reconciliation edge has a missing endpoint`);
        need(end.kind, id);
      }
      if (item.link !== undefined) need(item.link.kind, Number(item.link.id));
    }
    // A revision may name a retracted subject, whose key edge was retracted with it: its identity, and its ends', is read
    // from the rows the graph holds rather than from active statements.
    const storedIdsByKind = new Map<string, Set<number>>();
    const needStored = (kind: string, id: number): void => {
      let ids = storedIdsByKind.get(kind);
      if (ids === undefined) { ids = new Set(); storedIdsByKind.set(kind, ids); }
      ids.add(id);
    };
    for (const sequence of coveredSequences.vertices) needStored(identityOf('vertex', sequence).name, Number(sequence.id));
    for (const sequence of coveredSequences.edges) {
      const row = identityOf('edge', sequence);
      for (const id of [Number(row.from_node), Number(row.to_node)]) needStored(byEnd.get(id)!.kind, id);
    }
    for (const item of selected) {
      if (item.link?.supportSourceKind !== undefined && item.link.supportSourceId !== undefined) {
        needStored(item.link.supportSourceKind, Number(item.link.supportSourceId));
      }
    }
    const stored = scope?.edgeOnly === true;
    if (stored) for (const [kind, ids] of idsByKind) for (const id of ids) needStored(kind, id);
    const storedRefs = await referencesByKind(tx, contract, storedIdsByKind, selector, { stored: true });
    const refs = stored ? storedRefs : await referencesByKind(tx, contract, idsByKind, selector, { scoped: scope?.keys !== undefined });
    const reference = (kind: string, id: number) => sdkReference(refs.get(kind)!.get(id)!);
    const storedReference = (kind: string, id: number) => sdkReference(storedRefs.get(kind)!.get(id)!);
    const revisions: PluginSubjectRevision[] = [
      ...coveredSequences.vertices.map(sequence => ({
        subject: { sort: 'vertex' as const, ...storedReference(identityOf('vertex', sequence).name, Number(sequence.id)) },
        recordedSequence: String(sequence.recordedSequence),
      })),
      ...coveredSequences.edges.map(sequence => {
        const row = identityOf('edge', sequence);
        return {
          subject: { sort: 'edge' as const, kind: row.name, from: storedReference(byEnd.get(Number(row.from_node))!.kind, Number(row.from_node)), to: storedReference(byEnd.get(Number(row.to_node))!.kind, Number(row.to_node)), ...(row.discriminator === undefined || row.discriminator === '' ? {} : { discriminator: row.discriminator }) },
          recordedSequence: String(sequence.recordedSequence),
        };
      }),
    ].sort((left, right) => { const a = canonicalAssertionValue(left.subject), b = canonicalAssertionValue(right.subject); return a === b ? 0 : a < b ? -1 : 1; });
    const vertices: PluginVertexResult[] = [];
    const edges: PluginEdgeResult[] = [];
    for (const item of selected) {
      const values = Object.fromEntries(item.own.filter(assertion => assertion.property !== '$exists').map(assertion => [assertion.property, assertion.value]));
      let evidence: PluginEvidence | undefined;
      if (item.link !== undefined) {
        const { locator } = JSON.parse(item.link.discriminator) as { locator: Record<string, unknown> };
        const source = item.link.supportSourceKind !== undefined && item.link.supportSourceId !== undefined
          ? storedReference(item.link.supportSourceKind, Number(item.link.supportSourceId))
          : undefined;
        evidence = { target: reference(item.link.kind, Number(item.link.id)),
          ...(source === undefined ? {} : { source }),
          ...(typeof locator['path'] === 'string' ? { path: locator['path'] } : {}),
          ...(typeof locator['commit'] === 'string' ? { commit: locator['commit'] } : {}),
          ...(typeof locator.digest === 'string' ? { digest: locator.digest } : {}),
          ...(typeof locator['lineStart'] === 'number' ? { lineStart: locator['lineStart'] } : {}),
          ...(typeof locator['lineEnd'] === 'number' ? { lineEnd: locator['lineEnd'] } : {}) };
      }
      if (item.sort === 'vertex') {
        const ref = reference(item.name, Number(item.row.id));
        vertices.push({ kind: item.name, key: ref.key, ...(ref.keyEdges === undefined ? {} : { keyEdges: ref.keyEdges }), values, ...(evidence === undefined ? {} : { evidence }) });
      } else edges.push({ kind: item.name,
        from: reference(byEnd.get(Number(item.row.from_node))!.kind, Number(item.row.from_node)),
        to: reference(byEnd.get(Number(item.row.to_node))!.kind, Number(item.row.to_node)),
        ...(item.row.discriminator === '' ? {} : { discriminator: item.row.discriminator }), values, ...(evidence === undefined ? {} : { evidence }) });
    }
    // Decision 0039 item 24: the answer states what it covered, so a batch claims absence only where the read looked. A
    // path bounds the subjects by evidence the answer cannot enumerate, so such a read covers no key by default and
    // vouches only for the positions it names.
    const coverageKeys = scope !== undefined && scope.paths !== undefined ? [] : scope?.keys;
    const coverage: PluginReconciliationCoverage = {
      ...(kinds.length === 1 ? { vertices: { kind: kinds[0]!, ...(coverageKeys === undefined ? {} : { keys: [...coverageKeys] }) } } : {}),
      edges: [...edgeKinds],
    };
    return { vertices, edges, revisions, coverage };
  }));
}
