/** Effective graph records from typed assertions (decision 0039, items 14, 25 and 30). */
import type { DatabaseOwner } from '../adapters/database-owner.js';
import type { GraphContract, KeyValueDraft } from './contract.js';
import { assertionValueTableName, hasExactKey } from './contract.js';
import type { SqlExecutor } from '../sql-driver.js';
import type { KindsManifest } from '../product/manifest/kinds.js';
import { withSpan } from '../obs/trace.js';
import { raise } from '../model/raise.js';
import { byCodePoint } from '../model/order.js';
import { checkRoleProperties, semanticRoleFields } from '../model/semantic-role-protocol.js';
import { activeSubjectsSql, assertionSelectionSql, loadAssertionsBatch, type StoredAssertion } from './assertion-read.js';
import { listDisputeSlots, type DisputeSlotScope } from './dispute-read.js';
import { mergedEdgeCandidatesSql } from './merge-candidates.js';
import { withAssertionContract, isDisputableProperty, vertexKindPresentSql, edgeKindPresentSql } from './system-contract.js';
import { GIT_KINDS } from '../fill/stages/git-contract.js';

export interface AssertionRecord {
  id: number; uid: string; key: Record<string, unknown>; values: Record<string, unknown>;
  assertions: StoredAssertion[]; selectedAssertions: readonly StoredAssertion[]; activeSources: readonly string[]; from?: number; to?: number; discriminator?: string;
}

export interface AssertionRecordRequest {
  readonly sort: 'vertex' | 'edge';
  readonly kind: string;
  readonly fields: readonly string[];
  readonly repositoryKinds?: readonly (string | import('./assertion-read.js').RepositoryRelation)[];
  readonly subjectUids?: readonly string[];
  readonly subjectIds?: readonly number[];
  readonly subjectKeys?: readonly Readonly<Record<string, unknown>>[];
  /**
   * The subjects a declared field's own value table names: one that ever stated one of these values on the field is a
   * candidate, and the caller keeps the ones that state it now (madarch-khdwz). The walk is the lookup
   * `readKindSubjectsByValue` makes, so the rows are the subjects that stated a value and never the kind's own size.
   */
  readonly subjectValues?: readonly { readonly field: string; readonly values: readonly unknown[] }[];
  readonly edgeEndpoints?: { readonly direction: 'from' | 'to'; readonly ids: readonly number[] };
  readonly identities?: readonly { id: number; uid: string; key: Record<string, unknown> }[];
}
export interface AssertionRecordSelector {
  readonly contract?: GraphContract;
  readonly validAt?: string;
  readonly recordedAt?: string;
  readonly contexts?: readonly number[];
  readonly contextRecordedThrough?: Readonly<Record<number, string | null>>;
  /**
   * Read as this statement sees the graph rather than as the transaction's start saw it: a
   * writer's own rows are its writes' `clock_timestamp()`s, and a statement that begins after
   * them stands after them, so a caller that has just written needs no clock round-trip of its
   * own to read what it wrote (madarch-64o5.176).
   */
  readonly currentStatement?: boolean;
  /** Use transaction visibility for immediate fill control records when neither as-of time is supplied. */
  readonly currentFillState?: boolean;
  /** Use transaction visibility for immediate installation records under the graph write lock. */
  readonly currentInstallation?: boolean;
  /**
   * Read the rows a current-value answer is made of instead of every history row: the selected assertion of each
   * stream and the ones that still stand. Only a caller that reads `selected`/`active`/`values`/`selectedAssertions`
   * /`activeSources` may ask for it; a reader of opinions or evidence stays on the default history read.
   */
  readonly currentValues?: boolean;
  readonly selectedOnly?: boolean;
  readonly includeEvidence?: boolean;
  /** Keep matching identities before reading their assertion fields and evidence. */
  readonly matchIdentity?: (identity: Pick<AssertionRecord, 'uid' | 'key'>) => boolean;
  /** The caller already established in this snapshot that no persisted dispute anchors exist. */
  readonly disputeAnchorsAbsent?: true;
  /** Only load $exists values when the caller reads assertion activity and keys without property payloads. */
  readonly existenceValuesOnly?: boolean;
}

/** Current installation state keeps source and context fences, expiry, and exact validity boundaries. */
export const installationReadSelection = {
  currentInstallation: true, currentStatement: true, currentValues: true, includeEvidence: false,
} satisfies AssertionRecordSelector;

/** The subjects of one batch, per sort: dispute judgement is asked for these and for no others (madarch-47vw.8). */
function requestedSubjects(requests: readonly AssertionRecordRequest[], identities: readonly (readonly { id: number }[])[], hasMerges: boolean): DisputeSlotScope {
  const scope = { vertex: new Set<number>(), edge: new Set<number>() };
  for (const [index, request] of requests.entries()) for (const row of identities[index]!) scope[request.sort].add(Number(row.id));
  return { vertex: [...scope.vertex], edge: [...scope.edge], hasMerges };
}

/** A batch reads identities once, then applies item 25 entirely in SQL. */
export async function readKindsAssertions(tx: SqlExecutor, requests: readonly AssertionRecordRequest[], selector: AssertionRecordSelector = {}, projection?: 'values'): Promise<AssertionRecord[][]> {
  return await withSpan('graph.records.batch', {}, async () => {
    const suppliedIdentities = requests.every(request => request.identities !== undefined);
    const disputable = requests.some(request => ['$exists', ...request.fields].some(property => isDisputableProperty(request.sort, request.kind, property)));
    if (disputable && selector.contract === undefined) throw new Error(`${import.meta.path}:72: product assertion reads require an explicit graph contract for dispute resolution`);
    if (suppliedIdentities && requests.every(request => request.identities?.length === 0)) return requests.map(() => []);
    const currentInstant = (): string => selector.currentStatement === true ? 'statement_timestamp()' : 'transaction_timestamp()';
    // Share the anchor and clock probe with the merge probe when the caller needs both.
    const assumeMerges = suppliedIdentities && selector.currentFillState !== true;
    const probeDisputes = disputable && selector.disputeAnchorsAbsent !== true;
    const snapshot = !assumeMerges || probeDisputes
      ? (await tx.query<{ has_merges: boolean; anchored: boolean; now: string | Date }>(`
          SELECT ${assumeMerges ? 'TRUE' : vertexKindPresentSql('system.merge')} AS has_merges,
                 ${probeDisputes ? edgeKindPresentSql('system.dispute-anchor') : 'FALSE'} AS anchored,
                 ${currentInstant()} AS now`)).rows[0]!
      : undefined;
    const hasMerges = snapshot?.has_merges ?? assumeMerges;
    const parameters: unknown[] = [];
    const param = (value: unknown): string => { parameters.push(value); return `$${parameters.length}`; };
    let contextParameter: string | undefined;
    const context = (): string => contextParameter ??= param(selector.contexts?.[0] ?? 1) + '::bigint';
    const instant = (value: string | undefined): string => value === undefined ? currentInstant() : param(value) + '::timestamptz';
    let validParameter: string | undefined;
    let recordedParameter: string | undefined;
    const valid = (): string => validParameter ??= instant(selector.validAt);
    const recorded = (): string => recordedParameter ??= instant(selector.recordedAt);
    const canonical = (id: string): string => hasMerges ? `graph_merge_target(${id},${context()},${valid()},${recorded()})` : id;
    type Identity = { id: number; uid: string; key: Record<string, unknown>; from_node?: number; to_node?: number; discriminator?: string };
    const identities: Identity[][] = requests.map(request => [...request.identities ?? []]);
    const statements = requests.flatMap((request,index) => {
      if (request.identities !== undefined || request.subjectIds?.length === 0 || request.subjectUids?.length === 0 || request.subjectKeys?.length === 0 || request.edgeEndpoints?.ids.length === 0) return [];
      const kind = param(request.kind);
      const keyed = request.sort === 'vertex' && request.subjectKeys !== undefined;
      const where = [keyed ? `n.entity_id=(SELECT id FROM entity WHERE name=${kind})` : `k.name=${kind}`];
      let from = request.sort === 'vertex' ? 'node' : 'edge';
      if (request.sort === 'edge' && request.edgeEndpoints !== undefined) {
        const column = request.edgeEndpoints.direction === 'from' ? 'from_node' : 'to_node';
        const ids = `${param(request.edgeEndpoints.ids)}::bigint[]`;
        const contract = selector.contract;
        const keyEdge = contract?.vertex.some(vertex => vertex.keyEdges?.some(role => role.edge === request.kind));
        const systemEdge = contract?.edge.some(edge => edge.name === request.kind && edge.capability === 'system');
        if (hasMerges && !keyEdge && !systemEdge) {
          // Expand only the requested endpoints through merge membership and allocation indexes. Exact
          // visibility is still resolved by graph_edge_endpoint, on the resulting candidate edges only.
          from = `(
            WITH candidates AS MATERIALIZED (${mergedEdgeCandidatesSql(`SELECT unnest(${ids})`,column,`(SELECT id FROM entity WHERE name=${kind})`)})
            SELECT e.id,e.uid,e.entity_id,e.discriminator,
              graph_edge_endpoint(e.id,e.from_node,'from',${context()},${valid()},${recorded()}) AS from_node,
              graph_edge_endpoint(e.id,e.to_node,'to',${context()},${valid()},${recorded()}) AS to_node
            FROM candidates e
          )`;
        }
        where.push(`n.${column}=ANY(${ids})`);
      } else if (request.sort === 'edge' && hasMerges) from = `graph_effective_edges(${context()},${valid()},${recorded()})`;
      if (request.subjectIds !== undefined) { const subjects = param(request.subjectIds); where.push(request.sort === 'vertex' && hasMerges ? `n.id IN (SELECT ${canonical('requested.id')} FROM unnest(${subjects}::bigint[]) requested(id))` : `n.id=ANY(${subjects}::bigint[])`); }
      if (request.subjectUids !== undefined) { const subjects = param(request.subjectUids); where.push(request.sort === 'vertex' && hasMerges ? `n.id IN (SELECT ${canonical('requested.id')} FROM node requested WHERE requested.uid=ANY(${subjects}::uuid[]))` : `n.uid=ANY(${subjects}::uuid[])`); }
      if (request.sort === 'vertex' && request.subjectValues !== undefined) {
        // One value table walk per declared field, OR-ed: a field whose values name nobody is no clause, so a request
        // that names no value of any field narrows nothing (a caller that asks for no subject asks for none).
        const clauses = request.subjectValues.filter(named => named.values.length > 0).map(named => {
          const table = assertionValueTableName(request.kind, 'vertex', named.field);
          const values = param(named.values);
          const walked = `SELECT nv.id FROM "${table}" v JOIN assertion_vertex_subject s ON s.assertion_id=v.assertion_id JOIN edge e ON e.id=s.subject_edge_id JOIN node nv ON nv.id=e.to_node WHERE v.value=ANY(${values})`;
          return hasMerges ? `n.id IN (SELECT ${canonical('walked.id')} FROM (${walked}) walked)` : `n.id IN (${walked})`;
        });
        if (clauses.length > 0) where.push(`(${clauses.join(' OR ')})`);
      }
      if (request.sort === 'vertex' && request.subjectKeys !== undefined) {
        const keyFields = selector.contract?.vertex.find(kind => kind.name === request.kind)?.key ?? [];
        const exact = request.subjectKeys.filter(key => hasExactKey(keyFields, key));
        const partial = request.subjectKeys.filter(key => !exact.includes(key));
        const clauses = [];
        if (exact.length > 0) {
          const keys = `jsonb_array_elements(${param(JSON.stringify(exact))}::jsonb)`;
          // The hash selects index candidates. Only equality to a requested key admits a candidate.
          const matches = (alias: string) => `(jsonb_hash_extended(${alias}.key,0)=ANY(ARRAY(SELECT jsonb_hash_extended(value,0) FROM ${keys}))
            AND ${alias}.key IN (SELECT value FROM ${keys}))`;
          clauses.push(hasMerges
            ? `n.id IN (SELECT ${canonical('address.id')} FROM node address
                WHERE address.entity_id=(SELECT id FROM entity WHERE name=${kind}) AND ${matches('address')})`
            : matches('n'));
        }
        if (partial.length > 0) clauses.push(`EXISTS (SELECT 1 FROM jsonb_array_elements(${param(JSON.stringify(partial))}::jsonb) AS requested(key) WHERE n.key @> requested.key)`);
        where.push(`(${clauses.join(' OR ')})`);
      }
      if (request.sort === 'vertex' && hasMerges) where.push(`${canonical('n.id')}=n.id`);
      return [`SELECT ${index}::integer AS request_index,n.id,n.uid::text,${request.sort === 'vertex' ? 'n.key,NULL::bigint AS from_node,NULL::bigint AS to_node,NULL::text AS discriminator' : "'{}'::jsonb AS key,n.from_node,n.to_node,n.discriminator"} FROM ${from} n${keyed ? '' : ' JOIN entity k ON k.id=n.entity_id'} WHERE ${where.join(' AND ')}`];
    });
    if (statements.length > 0) for (const row of (await tx.query<Identity & { request_index: number }>(statements.join(' UNION ALL '),parameters)).rows) identities[Number(row.request_index)]!.push(row);
    if (selector.matchIdentity !== undefined) {
      for (const [index, rows] of identities.entries()) identities[index] = rows.filter(selector.matchIdentity);
    }
    if (identities.every(rows => rows.length === 0)) return requests.map(() => []);
    const resolvedAssertionIds: string[] = [];
    if (snapshot?.anchored) {
      const now = new Date((suppliedIdentities ? selector.recordedAt : undefined) ?? snapshot.now).toISOString();
      const disputes = await listDisputeSlots(tx, withAssertionContract(selector.contract!), {
        validAt: selector.validAt ?? now, recordedAt: selector.recordedAt ?? now, contexts: selector.contexts ?? [1],
        ...(selector.contextRecordedThrough === undefined ? {} : { contextRecordedThrough: selector.contextRecordedThrough }),
      }, requestedSubjects(requests, identities, hasMerges));
      for (const { dispute } of disputes) {
        if (dispute.selectedAssertionUid !== null) resolvedAssertionIds.push(dispute.selectedAssertionUid);
      }
    }
    const loaded = await loadAssertionsBatch(tx, requests.map((request, index) => ({
      sort: request.sort, kind: request.kind, properties: [...new Set(['$exists', ...request.fields])],
      ...(request.repositoryKinds === undefined ? {} : { repositoryKinds: request.repositoryKinds }),
      subjectIds: identities[index]!.map(row => Number(row.id)),
      keyProperties: selector.contract?.vertex.find(kind => kind.name === request.kind)?.key ?? [],
    })), { ...selector, projectMergedSubjects: hasMerges, resolvedAssertionIds }, projection);
    const bySubject = loaded.map(assertions => {
      const grouped = new Map<number, StoredAssertion[]>();
      for (const assertion of assertions) {
        const own = grouped.get(assertion.subjectId);
        if (own === undefined) grouped.set(assertion.subjectId, [assertion]);
        else own.push(assertion);
      }
      return grouped;
    });
    return requests.map((request,index) => identities[index]!.flatMap(row => {
      const own = bySubject[index]!.get(Number(row.id)) ?? [];
      const chosen = own.filter(assertion => assertion.selected);
      const existence = chosen.filter(assertion => assertion.property === '$exists');
      if (!existence.some(assertion => assertion.value === true)) return [];
      const values = Object.fromEntries(chosen.map(assertion => [assertion.property, assertion.value]));
      values['$exists'] = true;
      return [{ id: Number(row.id), uid: row.uid, key: row.key, values, assertions: own, selectedAssertions: chosen,
        activeSources: [...new Set(own.filter(assertion => assertion.active && assertion.property === '$exists' && assertion.value === true).map(assertion => assertion.source))],
        ...(request.sort === 'vertex' ? {} : { from: Number(row.from_node), to: Number(row.to_node), discriminator: row.discriminator! }) }];
    }));
  });
}

/** The existence assertion one source states for a kind: what a positive observation cites. */
export interface ChosenExistence { readonly id: string; readonly source: string; readonly subjectId: number }

/**
 * The existence assertion a source states for a kind, sought by the store rather than read out of the kind's records
 * (madarch-59r08, ALX-3203): the answer is the record the reader's own selection would choose first — the lowest
 * subject id that carries a selected existence assertion of this source — at the statements and rows of one subject
 * instead of the kind's size. `$exists` is not a disputable property (system-contract), so no dispute segment is asked.
 */
export async function readSourceExistenceIn(tx: SqlExecutor, kind: string, sourceUid: string, selector: { readonly validAt: string; readonly recordedAt: string; readonly contexts: readonly number[] }): Promise<ChosenExistence | undefined> {
  return await withSpan('graph.records.existence', { 'graph.kind': kind }, async () => {
    // Names, not parameters: the selection builder binds its own values first, and both are quoted here once.
    const literal = (value: string): string => "'" + value.replaceAll("'", "''") + "'";
    const raw = `SELECT 0 AS request_index,subject.id AS subject_id,statement.uid::text AS id,
      a.property,a.context_id,a.language,a.operation,a.valid_from,a.valid_to,a.recorded_at,a.recorded_sequence,v.value,
      (SELECT lineage.to_node::text FROM edge lineage
       WHERE lineage.from_node=a.assertion_id AND lineage.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')) AS source
    FROM node subject
    JOIN entity subject_kind ON subject_kind.id=subject.entity_id AND subject_kind.name=${literal(kind)}
    JOIN edge link ON link.to_node=subject.id AND link.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
    JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=link.id
    JOIN assertion a ON a.assertion_id=attachment.assertion_id AND a.property='$exists'
    JOIN node statement ON statement.id=a.assertion_id
    LEFT JOIN "${assertionValueTableName(kind, 'vertex', '$exists')}" v ON v.assertion_id=a.assertion_id
    WHERE EXISTS (SELECT 1 FROM edge lineage
      WHERE lineage.from_node=a.assertion_id AND lineage.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')
        AND lineage.to_node=(SELECT id FROM node WHERE uid=${literal(sourceUid)}::uuid))`;
    const selected = assertionSelectionSql(raw, {...selector, currentValues:true});
    // The store answers the chosen record alone: the process reads one row whatever the kind holds (ALX-3203).
    const found = (await tx.query<{ subject_id: string; id: string; source: string }>(
      `SELECT subject_id,id,source FROM (${selected}) chosen WHERE chosen.selected AND chosen.value=TRUE ORDER BY subject_id LIMIT 1`,
    )).rows[0];
    return found === undefined ? undefined : { id: found.id, source: found.source, subjectId: Number(found.subject_id) };
  });
}

/** Internal numeric joins never become public identities. */
export async function readKindAssertions(tx: SqlExecutor, sort: 'vertex' | 'edge', kind: string, fields: readonly string[], selector: AssertionRecordSelector & Pick<AssertionRecordRequest, 'subjectUids' | 'subjectIds' | 'identities' | 'repositoryKinds' | 'subjectKeys' | 'subjectValues' | 'edgeEndpoints'> = {}): Promise<AssertionRecord[]> {
  return await withSpan('graph.records.kind', { 'graph.kind': kind }, async () => (await readKindsAssertions(tx, [{ sort, kind, fields, ...(selector.repositoryKinds === undefined ? {} : { repositoryKinds: selector.repositoryKinds }), ...(selector.identities === undefined ? {} : { identities: selector.identities }), ...(selector.subjectUids === undefined ? {} : { subjectUids: selector.subjectUids }), ...(selector.subjectIds === undefined ? {} : { subjectIds: selector.subjectIds }), ...(selector.subjectKeys === undefined ? {} : { subjectKeys: selector.subjectKeys }), ...(selector.subjectValues === undefined ? {} : { subjectValues: selector.subjectValues }), ...(selector.edgeEndpoints === undefined ? {} : { edgeEndpoints: selector.edgeEndpoints }) }], selector))[0]!);
}

/** A subject one declared field's value names: its node, its uid and its own key. */
export interface NamedSubject {
  readonly id: number;
  readonly uid: string;
  readonly key: Record<string, unknown>;
}

/**
 * The subjects of one kind that state a value on a declared field: the field's own value table names the subjects that
 * stated it, and the walk meets those assertions and no other subject of the kind (decision 0039, item 25). The value
 * tables are read by their primary key, so a lookup field's value column is the generated index — the very walk a
 * lookup of one named subject makes (`madarch-64o5.74`). A subject that stated the value more than once is one subject: the
 * rows are distinct on the subject, not one per assertion.
 */
export async function readKindSubjectsByValue(tx: SqlExecutor, kind: string, field: string, value: unknown): Promise<NamedSubject[]> {
  return await readKindSubjectsByValues(tx, kind, field, [value]);
}

/** Indexed lookup for a set of values, in one database round trip. */
export async function readKindSubjectsByValues(tx: SqlExecutor, kind: string, field: string, values: readonly unknown[]): Promise<NamedSubject[]> {
  if (values.length === 0) return [];
  const table = assertionValueTableName(kind, 'vertex', field);
  const held = await withSpan('graph.records.value', { 'graph.kind': kind }, async () => await tx.query<{ id: string; uid: string; key: Record<string, unknown> }>(`SELECT DISTINCT n.id::text AS id,n.uid::text AS uid,n.key
    FROM "${table}" v
    JOIN assertion_vertex_subject s ON s.assertion_id=v.assertion_id
    JOIN edge e ON e.id=s.subject_edge_id
    JOIN node n ON n.id=e.to_node
    WHERE v.value=ANY($1)`, [values]));
  return held.rows.map(row => ({ id: Number(row.id), uid: row.uid, key: row.key }));
}

type SemanticRecord = Omit<AssertionRecord, 'key'>;

interface SemanticRequest { readonly role: string; readonly fields: readonly string[]; readonly edgeRole?: string; readonly subjectIds?: readonly number[] }
async function semanticRecordBatch(tx: SqlExecutor, requests: readonly SemanticRequest[], published?: KindsManifest, projection?: 'values'): Promise<SemanticRecord[][]> {
  const { readPublishedManifest } = await import('./manifest-publication.js');
  const { graphContractOf } = await import('../fill/stages/plugin-contract.js');
  const manifest = published ?? await readPublishedManifest(tx);
  if (manifest === undefined) throw new Error(`${import.meta.path}:113: semantic graph reads require the published manifest`);
  const contract = graphContractOf(manifest);
  const plans = requests.map(({ role, fields, edgeRole, subjectIds }) => {
    const binding = manifest.semanticBindings?.get(role);
    if (binding === undefined) throw new Error(`${manifest.file}:1: semantic-bindings.${role} is required by this read`);
    const edge = edgeRole === undefined ? undefined : binding.edges?.[edgeRole];
    if (edgeRole !== undefined && edge === undefined) throw new Error(`${manifest.file}:${binding.line}: semantic-bindings.${role}.edges.${edgeRole} is required by this read`);
    const kind = edge?.kind ?? binding.kind;
    const sort = edgeRole === undefined ? 'vertex' : 'edge';
    const mappings: Readonly<Record<string,string>> = edge === undefined ? binding.fields : edge.fields ?? {};
    const declaration = contract[sort].find(candidate => candidate.name === kind);
    if (declaration === undefined) throw new Error(`${manifest.file}:${binding.line}: semantic role ${role} names undeclared ${sort} ${kind}`);
    for (const field of fields) if (mappings[field] === undefined) throw new Error(`${manifest.file}:${binding.line}: semantic role ${role}${edgeRole === undefined ? '' : '.' + edgeRole} requires field binding ${field}`);
    const actualFields = [...new Set(fields.map(field => mappings[field]!))];
    for (const field of actualFields) if (!declaration.fields.some(candidate => candidate.name === field)) throw new Error(`${manifest.file}:${binding.line}: semantic role ${role} names undeclared field ${kind}.${field}`);
    const keys = 'key' in declaration ? declaration.key : [];
    return { role, edgeRole, binding, edge, mappings, keys, request: { sort, kind, fields: actualFields.filter(field => !keys.includes(field)), ...(subjectIds === undefined ? {} : { subjectIds }) } satisfies AssertionRecordRequest };
  });
  // One semantic record is its current value: the caller reads `values` or the rows that are `selected`, never the
  // history a filled store keeps for a page's opinions, so the read asks for the rows of a current-value answer alone
  // and the statement sorts what it will return rather than a whole kind's history (ALX-2081).
  const batches = await readKindsAssertions(tx, plans.map(plan => plan.request), { contract, currentValues: true, selectedOnly: projection === 'values', includeEvidence: false }, projection);
  return plans.map(({ role, edgeRole, binding, edge, mappings, keys }, index) => batches[index]!.map(row => {
    const values: Record<string,unknown> = {};
    for (const [semantic, actual] of Object.entries(mappings)) {
      // Declared identity fields are immutable keys, not asserted property fallbacks.
      let value = keys.includes(actual) ? row.key[actual] : row.values[actual];
      const vocabulary = edge === undefined ? binding.values?.[semantic] : undefined;
      if (vocabulary !== undefined && value != null) {
        const match = Object.entries(vocabulary).find(([, actualValue]) => actualValue === value);
        if (match === undefined) throw new Error(`${manifest.file}:${binding.line}: semantic role ${role}.${semantic} has no declared value for ${JSON.stringify(value)}`);
        value = match[0];
      }
      values[semantic] = value;
    }
    checkRoleProperties(edgeRole === undefined ? role : `${role}.${edgeRole}`, values, `${manifest.file}:${binding.line}`);
    return { ...row, values, ...(edge === undefined || edge.direction === 'from' ? {} : { from: row.to, to: row.from }) };
  }));
}


const fileFields = semanticRoleFields('file');
const repoFields = semanticRoleFields('repository');
const commitFields = semanticRoleFields('commit');
export interface FileRecord { readonly path:string; readonly mode:string|null; readonly blob:string|null; readonly bytes:number|null; readonly form:'text'|'binary'|null; readonly lines:number|null; readonly language:string|null; readonly candidates:readonly string[] }
export interface FileDate { readonly date:string; readonly offsetMin:number; readonly commit:string; readonly author:string }
export interface CommitRecord { readonly hash:string; readonly parents:readonly string[]; readonly author:{readonly name:string;readonly email:string}; readonly authorDate:string; readonly authorOffsetMin:number; readonly commitDate:string; readonly commitOffsetMin:number; readonly subject:string }
export interface RepositoryFacts { readonly nodeId:string; readonly name:string; readonly url:string; readonly defaultBranch:string|null; readonly asIsCommit:string|null; readonly hasTree:boolean; readonly fileCount:number; readonly commitCount:number; readonly directoryCount:number; readonly historyShallow:boolean|null }
function scalar(row: SemanticRecord | undefined, field: string): unknown { return row?.values[field]; }
function text(v:unknown):string|null { return v == null ? null : String(v); }
function number(v:unknown):number|null { return v == null ? null : Number(v); }
/** 0039 item 1: a reader traverses relations, so a repository's files are its whole contains tree, not its direct children. */
function contained(root: number, edges: readonly SemanticRecord[]): Set<number> {
  const children = new Map<number, number[]>();
  for (const edge of edges) {
    if (edge.from === undefined || edge.to === undefined) continue;
    const from = Number(edge.from), held = children.get(from) ?? [];
    held.push(Number(edge.to));
    children.set(from, held);
  }
  const reached = new Set<number>();
  const queue = [Number(root)];
  while (queue.length > 0) {
    for (const child of children.get(queue.pop()!) ?? []) if (!reached.has(child)) { reached.add(child); queue.push(child); }
  }
  return reached;
}
function file(row:SemanticRecord):FileRecord { const v=row.values; return {path:String(v['path']),mode:text(v['mode']),blob:text(v['blob']),bytes:number(v['bytes']),form:v['form']==='text'||v['form']==='binary'?v['form']:null,lines:number(v['lines']),language:text(v['language']),candidates:Array.isArray(v['languages'])?v['languages'] as string[]:[]}; }

async function files(tx: SqlExecutor, name: string, manifest?: KindsManifest) {
  const [repositories = []] = await semanticRecordBatch(tx, [{ role: 'repository', fields: repoFields }], manifest);
  const repository = repositories.find(row => row.values['name'] === name);
  if (repository === undefined) return [];
  const [contains = [], allFiles = []] = await semanticRecordBatch(tx, [
    { role: 'repository', fields: [], edgeRole: 'contains' },
    { role: 'file', fields: fileFields },
  ], manifest);
  const ids = contained(repository.id, contains);
  return allFiles.filter(row => ids.has(row.id)).sort((a, b) => String(a.values['path']) < String(b.values['path']) ? -1 : 1);
}
export async function listFiles(owner:DatabaseOwner,input:{readonly repository:string;readonly prefix?:string;readonly language?:string;readonly after?:string;readonly limit:number;readonly projection?:'map'}, manifest?: KindsManifest):Promise<{readonly rows:readonly FileRecord[];readonly next:string|null}> {
 return await withSpan('records.listFiles',{},async()=>await owner.transaction('snapshot',async tx=>{const all=(await files(tx,input.repository,manifest)).map(file).filter(f=>(input.prefix===undefined||f.path.startsWith(input.prefix))&&(input.language===undefined||f.language===input.language)&&(input.after===undefined||f.path>input.after));const rows=all.slice(0,input.limit);return {rows,next:all.length>input.limit?rows.at(-1)!.path:null};}));
}
export async function productFileIndex(owner: DatabaseOwner, repository: string, manifest?: KindsManifest) {
  return (await listFiles(owner, { repository, limit: Number.MAX_SAFE_INTEGER }, manifest)).rows;
}

/**
 * One file of a pinned repository's current tree, as the graph holds it (ADR 0042, "R3 pinned-text index design"): the
 * canonical UID, path and blob a snapshot member names, beside the two facts that keep a file out of the searchable
 * corpus — its mode (a link or a submodule's commit) and its form (binary bytes are not text) — and whether the file
 * is removed. Nothing here is read from Git: a pinned-text snapshot stages what the graph says, and the pinned commit
 * is the repository's `asIs` pin.
 */
export interface PinnedFileFact {
  readonly uid: string;
  readonly path: string;
  readonly blob: string | null;
  readonly mode: string | null;
  readonly form: 'text' | 'binary' | null;
  /** The bytes the blob holds, as the graph states them: the bound a blob is excluded at before it is read. */
  readonly bytes: number | null;
  readonly removed: boolean;
}

/** One repository's pin: the commit its `asIs` edge names, or null when the graph names none. */
export interface PinnedRepositoryCommit {
  readonly repository: string;
  readonly commit: string | null;
}

/**
 * The pinned corpus of the named repositories, read in one snapshot: each repository's `asIs` commit and every file of
 * its current tree, by canonical UID. A repository the graph does not hold answers a null pin and no files, so a caller
 * that asked for an unknown name reads it as an absent pin rather than as an empty tree.
 *
 * The whole batch is one read: a product of two repositories pays one walk of its code records, not two (ALX-2081).
 */
export async function pinnedTextCorpusIn(
  tx: SqlExecutor, repositories: readonly string[], manifest: KindsManifest,
): Promise<{ readonly pins: readonly PinnedRepositoryCommit[]; readonly files: ReadonlyMap<string, readonly PinnedFileFact[]> }> {
  return await withSpan('records.pinnedCorpus', { 'graph.repositories': repositories.length }, async () => {
    const [held = [], fileRows = [], fileParents = [], asIsEdges = [], commits = []] = await semanticRecordBatch(tx, [
      { role: 'repository', fields: ['name'] },
      { role: 'file', fields: ['path', 'blob', 'mode', 'form', 'bytes'] },
      // The file's own repository edge, exactly as exact read resolves it: a file is a member only when the graph names
      // one parent repository for it, never by containment alone (ADR 0042 read gate; exact read's `taskFile`).
      { role: 'file', fields: [], edgeRole: 'repository' },
      { role: 'repository', fields: [], edgeRole: 'asIs' },
      { role: 'commit', fields: ['hash'] },
    ], manifest, 'values');
    const parents = new Map<string, string[]>();
    for (const edge of fileParents) {
      if (edge.from === undefined || edge.to === undefined) continue;
      const parent = String(edge.to);
      parents.set(String(edge.from), [...(parents.get(String(edge.from)) ?? []), parent]);
    }
    const pins: PinnedRepositoryCommit[] = [];
    const files = new Map<string, readonly PinnedFileFact[]>();
    for (const name of repositories) {
      const repository = held.find(row => row.values['name'] === name);
      if (repository === undefined) { pins.push({ repository: name, commit: null }); files.set(name, []); continue; }
      const asIs = asIsEdges.find(edge => edge.from === repository.id);
      const commit = text(scalar(commits.find(row => row.id === asIs?.to), 'hash'));
      pins.push({ repository: name, commit });
      files.set(name, fileRows.filter(row => {
        const held = parents.get(String(row.id)) ?? [];
        return held.length === 1 && held[0] === String(repository.id);
      }).map(row => ({
        uid: String(row.uid), path: String(row.values['path']), blob: text(row.values['blob']),
        mode: text(row.values['mode']), form: row.values['form'] === 'text' || row.values['form'] === 'binary' ? row.values['form'] : null,
        bytes: number(row.values['bytes']), removed: row.values['removedAt'] != null || text(row.values['blob']) === null,
      })));
    }
    return { pins, files };
  });
}

/**
 * Every repository the store holds, read through the `repository` role the product binds. A product that binds no such
 * role and declares no `code.repository` kind holds no repository vertex at all, so the read answers none instead of
 * refusing by the manifest's own words (`semanticRecordBatch`): a product of files and no repository is a product the
 * engine must still read and must still finish filling (madarch-lr3x, test/daemon-one-store.test.ts). Either signal
 * alone is a product that may hold repositories — a catalogue that names its repository kind otherwise than
 * `code.repository` (a fixture's own kind) binds the role to that kind, and a product that declares the kind and binds
 * no role has repository vertices a plugin wrote — so the read follows the binding and refuses the missing binding
 * rather than answering none (ALX-2319 review); `bindsRepositoryRole` is what the fill's finish asks instead.
 */
export async function listRepositories(owner:DatabaseOwner,_declared?:ReadonlySet<string>):Promise<readonly {name:string;url:string;defaultBranch:string|null;asIsCommit:string|null}[]> { return await withSpan('records.repositories',{},async()=>await owner.transaction('snapshot',async tx=>{ const { readPublishedManifest } = await import('./manifest-publication.js'); const manifest=await readPublishedManifest(tx); if(manifest!==undefined&&manifest.semanticBindings?.get('repository')===undefined&&!manifest.kinds.has(GIT_KINDS.repository))return []; const [repos=[],edges=[],commits=[]]=await semanticRecordBatch(tx,[{role:'repository',fields:repoFields},{role:'repository',fields:[],edgeRole:'asIs'},{role:'commit',fields:['hash']}],manifest);return repos.map(r=>({name:String(r.values['name']),url:text(r.values['url'])??'',defaultBranch:text(r.values['default_branch']),asIsCommit:text(scalar(commits.find(c=>c.id===edges.find(e=>e.from===r.id)?.to),'hash'))})).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);})); }
/**
 * Whether the published manifest binds the `repository` semantic role. A product that binds none fills no repository a
 * reader can open, though its store may still hold repository vertices a plugin wrote (disk writes one per pin), so the
 * fill that ends records no pin instead of failing on a role the product never declared (madarch-lr3x). The read itself
 * answers a product that binds no role and declares no `code.repository` kind with none, and refuses one that declares
 * the kind and lost the binding (`listRepositories`): the fill's finish and the reader's answer are two questions, and
 * only the second one is the binding's to refuse.
 */
export async function bindsRepositoryRole(owner: DatabaseOwner): Promise<boolean> {
  return await owner.transaction('snapshot', async tx => {
    const { readPublishedManifest } = await import('./manifest-publication.js');
    return (await readPublishedManifest(tx))?.semanticBindings?.get('repository') !== undefined;
  });
}
/** One repository's facts, read from the code records every repository of the product shares (see repositoryFactsAll). */
function repositoryFactOf(r:SemanticRecord,contains:readonly SemanticRecord[],fs:readonly SemanticRecord[],dirs:readonly SemanticRecord[],history:readonly SemanticRecord[],asIsEdges:readonly SemanticRecord[],commits:readonly SemanticRecord[]):RepositoryFacts { const ids=contained(Number(r.id),contains);const asIs=asIsEdges.find(e=>e.from===r.id);return {nodeId:String(r.id),name:String(r.values['name']),url:text(r.values['url'])??'',defaultBranch:text(r.values['default_branch']),asIsCommit:text(scalar(commits.find(c=>c.id===asIs?.to),'hash')),hasTree:typeof r.values['tree_snapshot'] === 'string' && r.values['tree_snapshot'].length > 0,fileCount:fs.filter(f=>ids.has(f.id)).length,directoryCount:dirs.filter(d=>ids.has(d.id)).length,commitCount:history.filter(e=>e.from===r.id).length,historyShallow:typeof r.values['history_shallow']==='boolean'?r.values['history_shallow']:null}; }
/**
 * Every repository's facts, in one pass: the code records are the product's, not one repository's, so a product of two
 * repositories reads its files, directories and contains edges once rather than once per repository (ALX-2081).
 */
export async function repositoryFactsAll(owner:DatabaseOwner,_declared?:ReadonlySet<string>):Promise<readonly RepositoryFacts[]> { return await withSpan('records.repositoryFacts',{},async()=>await owner.transaction('snapshot',async tx=>{ const [repositories=[]]=await semanticRecordBatch(tx,[{role:'repository',fields:repoFields}]);if(repositories.length===0)return [];const [contains=[],fs=[],dirs=[],history=[],asIsEdges=[],commits=[]]=await semanticRecordBatch(tx,[{role:'repository',fields:[],edgeRole:'contains'},{role:'file',fields:[]},{role:'directory',fields:[]},{role:'repository',fields:[],edgeRole:'history'},{role:'repository',fields:[],edgeRole:'asIs'},{role:'commit',fields:['hash']}]);return repositories.map(r=>repositoryFactOf(r,contains,fs,dirs,history,asIsEdges,commits)).sort((a,b)=>a.name<b.name?-1:a.name>b.name?1:0);})); }
export async function repositoryFacts(owner:DatabaseOwner,name:string,_declared?:ReadonlySet<string>):Promise<RepositoryFacts|null> { return await withSpan('records.repositoryFacts',{},async()=>await owner.transaction('snapshot',async tx=>{ const [repositories=[]]=await semanticRecordBatch(tx,[{role:'repository',fields:repoFields}]);const r=repositories.find(r=>r.values['name']===name);if(r===undefined)return null;const [contains=[],fs=[],dirs=[],history=[],asIsEdges=[],commits=[]]=await semanticRecordBatch(tx,[{role:'repository',fields:[],edgeRole:'contains'},{role:'file',fields:[]},{role:'directory',fields:[]},{role:'repository',fields:[],edgeRole:'history'},{role:'repository',fields:[],edgeRole:'asIs'},{role:'commit',fields:['hash']}]);return repositoryFactOf(r,contains,fs,dirs,history,asIsEdges,commits);})); }

/** Count a repository's reachable visible tree and history in the same graph snapshot. */
export async function repositoryCounts(
  owner: DatabaseOwner, preferred: string | undefined, publishedManifests?: Map<string, KindsManifest>,
  pinnedCatalogue?: { readonly stamp: string; readonly manifest: KindsManifest; readonly history?: RepositoryHistoryWindow & { readonly counts: ReadonlyMap<number, number> } },
): Promise<{files: number; folders: number; commits: number} | undefined> {
  return await withSpan('records.repositoryCounts', {}, () => owner.transaction('snapshot', async tx => {
    const { readPublishedManifestWithRevision } = await import('./manifest-publication.js');
    const { graphContractOf } = await import('../fill/stages/plugin-contract.js');
    const { storeStampIn } = await import('./fill-state.js');
    const pinned = pinnedCatalogue !== undefined && await storeStampIn(tx) === pinnedCatalogue.stamp
      ? pinnedCatalogue : undefined;
    const manifest = pinned?.manifest ?? (await readPublishedManifestWithRevision(tx, {}, publishedManifests))?.manifest;
    if (manifest === undefined) raise('semantic graph reads require the published manifest');
    const [repositories = []] = await semanticRecordBatch(tx, [{role: 'repository', fields: ['name']}], manifest);
    repositories.sort((a, b) => byCodePoint(String(a.values.name), String(b.values.name)));
    const repository = repositories.find(row => row.values.name === preferred) ?? repositories[0];
    if (repository === undefined) return undefined;
    const binding = (role: string) => {
      const found = manifest.semanticBindings?.get(role);
      if (found === undefined) throw new Error(`${manifest.file}:1: semantic-bindings.${role} is required by this read`);
      return found;
    };
    const repo = binding('repository');
    const file = binding('file');
    const directory = binding('directory');
    const relation = (role: string) => {
      const found = repo.edges?.[role];
      if (found === undefined) throw new Error(`${manifest.file}:${repo.line}: semantic-bindings.repository.edges.${role} is required by this read`);
      return found;
    };
    const contains = relation('contains');
    const history = relation('history');
    const contract = graphContractOf(manifest);
    for (const [sort, kind] of [['vertex', file.kind], ['vertex', directory.kind], ['edge', contains.kind], ['edge', history.kind]] as const) {
      if (!contract[sort].some(declaration => declaration.name === kind)) {
        throw new Error(`${manifest.file}:${repo.line}: semantic binding names undeclared ${sort} ${kind}`);
      }
    }
    const {now: instant, merges} = (await tx.query<{now: string | Date; merges: boolean}>(`
      SELECT transaction_timestamp() AS now, ${vertexKindPresentSql('system.merge')} AS merges`
    )).rows[0]!;
    if (merges) {
      // Semantic file and directory identities are canonical, while a containment path can cross historical endpoints.
      const [links = [], files = [], folders = [], commits = []] = await semanticRecordBatch(tx, [
        {role: 'repository', fields: [], edgeRole: 'contains'}, {role: 'file', fields: []},
        {role: 'directory', fields: []}, {role: 'repository', fields: [], edgeRole: 'history'},
      ], manifest);
      const tree = contained(repository.id, links);
      return {
        files: files.filter(row => tree.has(row.id)).length,
        folders: folders.filter(row => tree.has(row.id)).length,
        commits: commits.filter(row => row.from === repository.id).length,
      };
    }

    const now = new Date(instant).toISOString();
    const contexts = [1];
    const disputes = await listDisputeSlots(tx, withAssertionContract(contract), {validAt: now, recordedAt: now, contexts});
    const resolvedAssertionIds = disputes.flatMap(({dispute}) => dispute.selectedAssertionUid === null ? [] : [dispute.selectedAssertionUid]);
    const historyWindow = pinned?.history;
    const reusedHistory = historyWindow !== undefined && now >= historyWindow.at
      && (historyWindow.until === null || now < historyWindow.until)
      && resolvedAssertionIds.length === historyWindow.resolvedAssertionIds.length
      && resolvedAssertionIds.every(id => historyWindow.resolvedAssertionIds.includes(id))
      ? historyWindow.counts.get(repository.id) ?? null : null;
    const options = {validAt: now, recordedAt: now, contexts, structuralSubjects: false, batchSelection: true,
      resolvedAssertionIds};
    const vertices = activeSubjectsSql('vertex', [...new Set([file.kind, directory.kind])], {...options, includeKind: true});
    const containsIds = activeSubjectsSql('edge', [contains.kind], {...options, edgeCandidates: 'SELECT id FROM candidate_links WHERE id IS NOT NULL'});
    const historyIds = activeSubjectsSql('edge', [history.kind], {...options, edgeCandidates: 'SELECT id FROM repository_history'});
    const from = contains.direction === 'from' ? 'from_node' : 'to_node';
    const to = contains.direction === 'from' ? 'to_node' : 'from_node';
    const historyFrom = history.direction === 'from' ? 'from_node' : 'to_node';
    const result = await tx.query<{files: number; folders: number; commits: number}>(`
      WITH RECURSIVE candidate_links(id, parent, child) AS (
        SELECT NULL::bigint, NULL::bigint, $1::bigint
        UNION
        SELECT link.id, parent.child, link.child FROM candidate_links parent
        CROSS JOIN LATERAL (
          SELECT id, ${to} AS child FROM edge
          WHERE entity_id=(SELECT id FROM entity WHERE name=$5) AND ${from}=parent.child
          OFFSET 0
        ) link
      ), repository_history AS MATERIALIZED (
        SELECT id FROM edge WHERE entity_id=(SELECT id FROM entity WHERE name=$4) AND ${historyFrom}=$1
      ), visible_links AS MATERIALIZED (
        SELECT link.parent,link.child FROM candidate_links link JOIN (${containsIds}) active ON active.subject_id=link.id
      ), tree(id) AS (
        SELECT child FROM visible_links WHERE parent=$1
        UNION
        SELECT link.child FROM tree JOIN visible_links link ON link.parent=tree.id
      ), visible_vertices AS MATERIALIZED (${vertices})
      SELECT count(*) FILTER (WHERE active.kind=$2)::int AS files,
        count(*) FILTER (WHERE active.kind=$3)::int AS folders,
        COALESCE($6::int,(SELECT count(*)::int FROM (${historyIds}) active)) AS commits
      FROM tree JOIN visible_vertices active ON active.subject_id=tree.id`,
    [repository.id, file.kind, directory.kind, history.kind, contains.kind, reusedHistory]);
    return result.rows[0]!;
  }));
}

interface RepositoryHistoryWindow {
  readonly at: string;
  readonly until: string | null;
  readonly resolvedAssertionIds: readonly string[];
}

/** A pin needs the current commit and the history length, without the repository's file tree or its other commits. */
export async function repositoryPins(owner: DatabaseOwner, manifest: KindsManifest) {
  return await withSpan('records.repositoryPins', {}, () => owner.transaction('snapshot', async tx => {
    const [repositories = []] = await semanticRecordBatch(tx, [{ role: 'repository', fields: ['name', 'url', 'history_shallow'] }], manifest);
    if (repositories.length === 0) return [];
    const [headEdges = []] = await semanticRecordBatch(tx, [
      { role: 'repository', fields: [], edgeRole: 'asIs' },
    ], manifest);
    const historyBinding = manifest.semanticBindings?.get('repository')?.edges?.['history'];
    if (historyBinding === undefined) throw new Error(`${manifest.file}:1: semantic-bindings.repository.edges.history is required by this read`);
    const { graphContractOf } = await import('../fill/stages/plugin-contract.js');
    const contract = graphContractOf(manifest);
    if (!contract.edge.some(edge => edge.name === historyBinding.kind)) throw new Error(`${manifest.file}:1: semantic role repository.history names undeclared edge ${historyBinding.kind}`);
    const snapshot = (await tx.query<{now:string|Date;merges:boolean}>(`SELECT transaction_timestamp() AS now, ${vertexKindPresentSql('system.merge')} AS merges`)).rows[0]!;
    const now = new Date(snapshot.now).toISOString(), contexts = [1];
    const disputes = await listDisputeSlots(tx, withAssertionContract(contract), {validAt:now,recordedAt:now,contexts});
    const resolvedAssertionIds = disputes.flatMap(slot=>slot.dispute.selectedAssertionUid===null?[]:[slot.dispute.selectedAssertionUid]);
    const active = activeSubjectsSql('edge',[historyBinding.kind],{validAt:now,recordedAt:now,contexts,resolvedAssertionIds,projectMergedSubjects:snapshot.merges});
    const source = snapshot.merges ? 'graph_effective_edges(1,$2::timestamptz,$2::timestamptz)' : '(SELECT * FROM edge WHERE $2::timestamptz IS NOT NULL)';
    const parent = historyBinding.direction === 'from' ? 'from_node' : 'to_node';
    const history = await tx.query<{parent:string;count:string}>(`SELECT e.${parent}::text AS parent,count(*)::text AS count FROM (${active}) active JOIN ${source} e ON e.id=active.subject_id WHERE e.${parent}=ANY($1::bigint[]) GROUP BY e.${parent}`,[repositories.map(row=>row.id),now]);
    // A validity or recorded-time boundary can change history without a write. Stop sharing the pin's count there.
    const historyWindow: RepositoryHistoryWindow | undefined = snapshot.merges ? undefined : {
      at: now, resolvedAssertionIds,
      until: (await tx.query<{until: Date | null}>(`
        SELECT min(least(CASE WHEN a.valid_from>$1 THEN a.valid_from END,
                         CASE WHEN a.valid_to>$1 THEN a.valid_to END,
                         CASE WHEN a.recorded_at>$1 THEN a.recorded_at END)) AS until
        FROM assertion a
        WHERE a.property='$exists' AND a.context_id=1
          AND (a.valid_from>$1 OR a.valid_to>$1 OR a.recorded_at>$1)
          AND EXISTS (
            SELECT 1 FROM assertion_edge_subject attachment JOIN edge e ON e.id=attachment.edge_id
            WHERE attachment.assertion_id=a.assertion_id AND e.${parent}=ANY($3::bigint[])
              AND e.entity_id=(SELECT id FROM entity WHERE name=$2)
          )`, [now, historyBinding.kind, repositories.map(row => row.id)])).rows[0]!.until?.toISOString() ?? null,
    };
    const [heads = []] = await semanticRecordBatch(tx, [{ role: 'commit', fields: ['hash', 'commit_date'], subjectIds: headEdges.flatMap(edge => edge.to === undefined ? [] : [edge.to]) }], manifest);
    const byNode = new Map(heads.map(head => [head.id, head]));
    const commits = new Map(history.rows.map(row => [Number(row.parent), Number(row.count)]));
    return repositories.map(repository => {
      const target = headEdges.find(edge => edge.from === repository.id)?.to;
      const head = target === undefined ? undefined : byNode.get(target);
      const hash = text(scalar(head, 'hash')) ?? '';
      const count = commits.get(repository.id) ?? 0;
      return {
        name: String(repository.values['name']), url: text(repository.values['url']) ?? '', scope: String(repository.id),
        head: hash, commit: hash, commitDate: text(scalar(head, 'commit_date')),
        commits: count, filledCommits: repository.values['history_shallow'] === true ? 0 : count, historyWindow,
      };
    }).sort((left, right) => byCodePoint(left.name, right.name));
  }));
}
function gitClock(value:unknown,offset:number):string { if(value==null)return '';const local=new Date(new Date(String(value)).getTime()+offset*60000).toISOString().slice(0,19);return `${local}${offset<0?'-':'+'}${String(Math.floor(Math.abs(offset)/60)).padStart(2,'0')}:${String(Math.abs(offset)%60).padStart(2,'0')}`; }
function commitRecord(hash:string,commits:readonly SemanticRecord[],parents:readonly SemanticRecord[],authoredEdges:readonly SemanticRecord[],authors:readonly SemanticRecord[]):CommitRecord|null {
 const c=commits.find(c=>c.values['hash']===hash);if(c===undefined)return null;
 const parentEdges=parents.filter(e=>e.from===c.id).sort((a,b)=>Number(a.values['position'])-Number(b.values['position']));
 const authored=authoredEdges.find(e=>e.to===c.id);const author=authors.find(a=>a.id===authored?.from);
 const ao=Number(c.values['author_offset_min']??0),co=Number(c.values['commit_offset_min']??0);
 return {hash,parents:parentEdges.map(e=>String(scalar(commits.find(c=>c.id===e.to),'hash'))),author:{name:String(scalar(author,'name')??''),email:String(scalar(author,'email')??'')},subject:String(c.values['subject']??''),authorDate:gitClock(c.values['author_date'],ao),authorOffsetMin:ao,commitDate:gitClock(c.values['commit_date'],co),commitOffsetMin:co};
}
async function commit(tx:SqlExecutor,hash:string):Promise<CommitRecord|null> {
 const [commits=[]]=await semanticRecordBatch(tx,[{role:'commit',fields:commitFields}]);
 if(!commits.some(c=>c.values['hash']===hash))return null;
 const [parents=[],authored=[],authors=[]]=await semanticRecordBatch(tx,[{role:'commit',fields:semanticRoleFields('commit.parent'),edgeRole:'parent'},{role:'author',fields:[],edgeRole:'authored'},{role:'author',fields:semanticRoleFields('author')}]);
 return commitRecord(hash,commits,parents,authored,authors);
}
export async function commitFacts(owner:DatabaseOwner,_repository:string,hash:string):Promise<CommitRecord|null> {return await withSpan('records.commitFacts',{},async()=>await owner.transaction('snapshot',tx=>commit(tx,hash)));}
export async function fileFacts(owner:DatabaseOwner,repositoryName:string,path:string,options:{readonly history?:boolean}={}):Promise<(FileRecord&{readonly created:FileDate|null;readonly modified:FileDate|null;readonly commitCount:number;readonly authors:readonly string[]})|null>{return await withSpan('records.fileFacts',{},async()=>await owner.transaction('snapshot',async tx=>{const f=(await files(tx,repositoryName)).find(f=>f.values['path']===path);if(f===undefined)return null;const history: {walk:number;fact:FileDate}[]=[];if(options.history!==false){const [repositories=[],renamed=[],touched=[],walks=[],commits=[],parents=[],authored=[],authors=[]]=await semanticRecordBatch(tx,[{role:'repository',fields:repoFields},{role:'file',fields:[],edgeRole:'renamedFrom'},{role:'commit',fields:[],edgeRole:'touched'},{role:'repository',fields:semanticRoleFields('repository.history'),edgeRole:'history'},{role:'commit',fields:commitFields},{role:'commit',fields:semanticRoleFields('commit.parent'),edgeRole:'parent'},{role:'author',fields:[],edgeRole:'authored'},{role:'author',fields:semanticRoleFields('author')}]);const repo=repositories.find(r=>r.values['name']===repositoryName);const ids=new Set([f.id]);let changed=true;while(changed){changed=false;for(const e of renamed)if(ids.has(e.from!)&&!ids.has(e.to!)){ids.add(e.to!);changed=true;}}for(const e of touched.filter(e=>ids.has(e.to!))){const walk=walks.find(w=>w.from===repo?.id&&w.to===e.from);if(walk===undefined)continue;const c=commits.find(c=>c.id===e.from);if(c===undefined)continue;const facts=commitRecord(String(c.values['hash']),commits,parents,authored,authors);if(facts!==null)history.push({walk:Number(walk.values['walk']),fact:{date:facts.commitDate,offsetMin:facts.commitOffsetMin,commit:facts.hash,author:facts.author.name}});}}history.sort((a,b)=>a.walk-b.walk);return {...file(f),created:history.at(-1)?.fact??null,modified:history[0]?.fact??null,commitCount:new Set(history.map(h=>h.fact.commit)).size,authors:[...new Set(history.map(h=>h.fact.author))].sort()};}));}
/** Count the requested effective vertex kinds in the caller's snapshot. */
export async function countEffectiveKinds(
  tx: SqlExecutor, names: readonly string[], contract: GraphContract, validAt?: string,
): Promise<Map<string, number>> {
  if (names.length === 0) return new Map();
  return await withSpan('records.effectiveKindCounts', {}, async () => {
    const found = await tx.query<{name: string; now: string; merges: boolean}>(`
      SELECT k.name, transaction_timestamp()::text AS now, ${vertexKindPresentSql('system.merge')} AS merges
      FROM entity k
      CROSS JOIN LATERAL (SELECT entity_id FROM node WHERE entity_id>=k.id ORDER BY entity_id LIMIT 1) first_row
      WHERE k.name=ANY($1::text[]) AND k.sort='node' AND first_row.entity_id=k.id`, [names]);
    const first = found.rows[0];
    if (first === undefined) return new Map();
    const {now: recordedAt, merges} = first;
    const present = found.rows.map(row => row.name);
    const valid = validAt ?? recordedAt;
    const contexts = [1];
    const disputes = await listDisputeSlots(tx, withAssertionContract(contract), {validAt: valid, recordedAt, contexts});
    const resolvedAssertionIds = disputes.flatMap(({ dispute }) =>
      dispute.selectedAssertionUid === null ? [] : [dispute.selectedAssertionUid]);
    const active = activeSubjectsSql('vertex', present, {
      validAt: valid, recordedAt, contexts, resolvedAssertionIds, projectMergedSubjects: merges, structuralSubjects: false,
      batchSelection: !merges, includeKind: !merges,
    });
    const result = await tx.query<{kind: string; n: string}>(merges ? `
      WITH active AS MATERIALIZED (${active})
      SELECT en.name AS kind,count(*)::text AS n
      FROM active JOIN node n ON n.id=active.subject_id JOIN entity en ON en.id=n.entity_id
      WHERE en.name=ANY($1::text[]) AND graph_merge_target(n.id,1,$2::timestamptz,$3::timestamptz)=n.id
      GROUP BY en.name` : `
      WITH active AS MATERIALIZED (${active})
      SELECT kind,count(*)::text AS n FROM active GROUP BY kind`, merges ? [present, valid, recordedAt] : []);
    return new Map(result.rows.map(({kind, n}) => [kind, Number(n)]));
  });
}

/** One currently supported assertion whose retained evidence is stale or unavailable. */
export interface StaleEvidence {
  readonly kind: string;
  readonly key: Readonly<Record<string, unknown>>;
  readonly opinion: string;
  readonly producer: string;
  readonly evidence: import('./contract.js').EvidenceEntry;
  readonly reason: string;
  readonly applicability: 'stale' | 'unavailable';
  readonly state: import('./evidence-read.js').EvidenceState;
}

function evidenceApplicability(state: StaleEvidence['state'], targetKind: string, supportKind?: string): StaleEvidence['applicability'] | undefined {
  if (state.currentApplicability === 'stale') return 'stale';
  if (state.availability === 'unavailable' || (targetKind === supportKind && state.currentApplicability === 'unknown')) return 'unavailable';
  return undefined;
}

type EvidencePosition = {
  readonly from_node: number;
  readonly to_node: number;
  readonly discriminator: string;
  readonly context_id: number;
};

type CurrentEvidenceLink = EvidencePosition & {
  readonly cursor: string;
  readonly assertion_uid: string;
  readonly property: string;
  readonly sort: 'vertex' | 'edge';
  readonly kind: string;
  readonly subject_id: number;
  readonly target: string;
  readonly target_kind: string;
  readonly target_key: Record<string, KeyValueDraft>;
};

function invalidEvidenceCursor(cursor: string): never {
  raise(`evidence cursor ${cursor} names no stored attachment`);
}

async function evidencePosition(tx: SqlExecutor, cursor: string): Promise<EvidencePosition> {
  const [assertionUid, linkUid, ...rest] = cursor.split(':');
  if (!assertionUid || !linkUid || rest.length !== 0) invalidEvidenceCursor(cursor);
  return await withSpan('graph.currentEvidence.cursor', {}, async () => {
    const { rows } = await tx.query<EvidencePosition>(`
      SELECT e.from_node,e.to_node,e.discriminator,e.context_id
      FROM edge e JOIN node origin ON origin.id=e.from_node
      WHERE e.uid=CASE WHEN pg_input_is_valid($1::text,'uuid') THEN $1::uuid END
        AND origin.uid=CASE WHEN pg_input_is_valid($2::text,'uuid') THEN $2::uuid END
        AND e.entity_id=(SELECT id FROM entity WHERE name='system.assertion-evidence')`, [linkUid, assertionUid]);
    return rows[0] ?? invalidEvidenceCursor(cursor);
  });
}

const currentEvidenceAssertion = `operation='assert' AND recorded_at<=$1::timestamptz
  AND valid_from<=$1::timestamptz AND (valid_to IS NULL OR valid_to>$1::timestamptz)`;

async function currentEvidenceTargets(tx: SqlExecutor, now: string): Promise<{ id: string; uid: string; kind: string }[]> {
  return await withSpan('graph.currentEvidence.targets', {}, async span => {
    const { rows } = await tx.query<{ id: string; uid: string; kind: string }>(`
      WITH targets AS MATERIALIZED (
        SELECT DISTINCT e.to_node
        FROM edge e
        CROSS JOIN LATERAL (
          SELECT 1 FROM assertion a WHERE a.assertion_id=e.from_node AND ${currentEvidenceAssertion}
          OFFSET 0
        ) active
        WHERE e.entity_id=(SELECT id FROM entity WHERE name='system.assertion-evidence')
      )
      SELECT n.id::text,n.uid::text,k.name AS kind
      FROM targets JOIN node n ON n.id=targets.to_node JOIN entity k ON k.id=n.entity_id`, [now]);
    span.setAttribute('graph.evidence.targets', rows.length);
    return rows;
  });
}

async function currentEvidenceLinks(tx: SqlExecutor, after: EvidencePosition | undefined, limit: number, now: string, targets?: readonly string[]): Promise<CurrentEvidenceLink[]> {
  const seek = after === undefined ? '' : `
        AND (e.from_node,e.to_node,e.discriminator,e.context_id)>($3::bigint,$4::bigint,$5::text,$6::bigint)`;
  const params: unknown[] = after === undefined ? [now, limit] : [now, limit, after.from_node, after.to_node, after.discriminator, after.context_id];
  const forTargets = targets === undefined ? '' : `AND e.to_node=ANY($${params.push(targets)}::bigint[])`;
  return await withSpan('graph.currentEvidence.links', {}, async span => {
    const { rows } = await tx.query<CurrentEvidenceLink>(`
    WITH links AS MATERIALIZED (
      SELECT e.uid,e.from_node,e.to_node,e.discriminator,e.context_id,a.property
      FROM edge e
      CROSS JOIN LATERAL (
        SELECT property FROM assertion
        WHERE assertion_id=e.from_node AND ${currentEvidenceAssertion}
        OFFSET 0
      ) a
      WHERE e.entity_id=(SELECT id FROM entity WHERE name='system.assertion-evidence')${seek} ${forTargets}
      ORDER BY e.from_node,e.to_node,e.discriminator,e.context_id LIMIT $2
    )
    SELECT origin.uid::text || ':' || links.uid::text AS cursor,origin.uid::text AS assertion_uid,
      links.from_node,links.to_node,links.discriminator,links.context_id,links.property,
      CASE WHEN vertex.id IS NULL THEN 'edge' ELSE 'vertex' END AS sort,kind.name AS kind,
      CASE WHEN vertex.id IS NOT NULL AND ${vertexKindPresentSql('system.merge')}
        THEN graph_assertion_target(vertex.id,links.from_node,1,$1::timestamptz,$1::timestamptz)
        ELSE coalesce(vertex.id,relation.id) END AS subject_id,
      target.uid::text AS target,target_kind.name AS target_kind,target.key AS target_key
    FROM links
    JOIN node origin ON origin.id=links.from_node
    LEFT JOIN assertion_vertex_subject av ON av.assertion_id=links.from_node
    LEFT JOIN edge subject ON subject.id=av.subject_edge_id
    LEFT JOIN node vertex ON vertex.id=subject.to_node
    LEFT JOIN assertion_edge_subject ae ON ae.assertion_id=links.from_node
    LEFT JOIN edge relation ON relation.id=ae.edge_id
    JOIN entity kind ON kind.id=coalesce(vertex.entity_id,relation.entity_id)
    JOIN node target ON target.id=links.to_node JOIN entity target_kind ON target_kind.id=target.entity_id
    ORDER BY links.from_node,links.to_node,links.discriminator,links.context_id`, params);
    span.setAttribute('graph.evidence.links', rows.length);
    return rows;
  });
}

/** Evaluate current assertion support without rewriting its independent historical validity. */
export async function vanishedCurrentEvidence(owner: DatabaseOwner, contract: GraphContract, query: import('./consistency.js').ConsistencyQuery & {
  readonly manifest?: Pick<KindsManifest, 'semanticBindings'>;
  /** Read all findings in one snapshot, advancing over sound targets before reading their assertion history. */
  readonly allFindings?: boolean;
} = {}): Promise<import('./consistency.js').ConsistencyPage<StaleEvidence>> {
  const limit = query.limit ?? 200;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw new Error(`${import.meta.path}:181: evidence page limit must be an integer from 1 to 1000`);
  const allFindings = query.allFindings === true;
  const pageLimit = allFindings ? Infinity : limit;
  return await withSpan('graph.vanishedCurrentEvidence', {}, async () => await owner.transaction('snapshot', async tx => {
    const { readPublishedManifest } = await import('./manifest-publication.js');
    const { evidenceSupportRoles } = await import('./evidence-support.js');
    const { readEvidenceStates } = await import('./evidence-read.js');
    const now = new Date((await tx.query<{ now: string | Date }>('SELECT transaction_timestamp() AS now')).rows[0]!.now).toISOString();
    const selector = { validAt: now, recordedAt: now, contexts: [1] };
    let resolvedManifest: Pick<KindsManifest, 'semanticBindings'> | undefined = query.manifest;
    const readManifest = async () => {
      if (resolvedManifest === undefined) resolvedManifest = await readPublishedManifest(tx);
      return resolvedManifest;
    };
    const readSupport = async () => evidenceSupportRoles((await readManifest())?.semanticBindings);
    const support = allFindings ? await readSupport() : undefined;
    const evidenceContract = withAssertionContract(contract);
    let possibleTargets: string[] | undefined;
    if (allFindings) {
      const targets = await currentEvidenceTargets(tx, now);
      // Current links already passed the time and operation check. Availability and applicability of an open
      // assertion depend only on its target. Historical proof and locator validation still run for reported rows.
      const states = await readEvidenceStates(tx, evidenceContract, targets.map(target => ({
        targetUid: target.uid, locator: null, assertion: { operation: 'assert', validTo: null },
      })), selector, support, { includeMixedSupportTargets: true });
      possibleTargets = targets.flatMap((target, index) =>
        evidenceApplicability(states[index]!, target.kind, support?.kind) === undefined ? [] : [target.id]);
      if (possibleTargets.length === 0) return { rows: [] };
    }
    const declarations = {
      vertex: new Map(contract.vertex.map(kind => [kind.name, new Set(['$exists', ...kind.fields.map(field => field.name).filter(field => !kind.key.includes(field))])])),
      edge: new Map(contract.edge.map(kind => [kind.name, new Set(['$exists', ...kind.fields.map(field => field.name)])])),
    };
    const candidates: { link: CurrentEvidenceLink; key: Record<string, unknown>; assertion: StoredAssertion }[] = [];
    const batchSize = allFindings ? 5_000 : limit + 1;
    let after = query.after ? await evidencePosition(tx, query.after) : undefined;
    // Ordinary cursor pages count all current attachments. The Problems listing only needs possible findings.
    while (candidates.length <= pageLimit) {
      const links = await currentEvidenceLinks(tx, after, batchSize, now, possibleTargets);
      const possible = links.filter(link => declarations[link.sort].get(link.kind)?.has(link.property));
      const requested = new Map<string, { sort: CurrentEvidenceLink['sort']; kind: string; fields: Set<string>; subjectIds: Set<number> }>();
      for (const link of possible) {
        const requestKey = `${link.sort}:${link.kind}`;
        let request = requested.get(requestKey);
        if (request === undefined) {
          request = { sort: link.sort, kind: link.kind, fields: new Set(), subjectIds: new Set() };
          requested.set(requestKey, request);
        }
        request.fields.add(link.property);
        request.subjectIds.add(link.subject_id);
      }
      const requests = [...requested.values()].map(request => ({ ...request, fields: [...request.fields], subjectIds: [...request.subjectIds] }));
      const batches = requests.length === 0 ? [] : await readKindsAssertions(tx, requests, {
        contract, ...selector, currentValues: true, includeEvidence: false,
      });
      const active = new Map<string, { key: Record<string, unknown>; assertion: StoredAssertion }>();
      for (const [index, records] of batches.entries()) for (const record of records) {
        const key = requests[index]!.sort === 'vertex' ? record.key : { from: record.from, to: record.to, discriminator: record.discriminator };
        for (const assertion of record.assertions) {
          if (assertion.active && record.activeSources.includes(assertion.source)) active.set(assertion.id, { key, assertion });
        }
      }
      for (const link of possible) {
        const entry = active.get(link.assertion_uid);
        if (entry === undefined) continue;
        candidates.push({ link, ...entry });
        if (candidates.length > pageLimit) break;
      }
      if (links.length < batchSize) break;
      after = links.at(-1);
    }
    if (candidates.length === 0) return { rows: [] };
    const selectedSupport = allFindings ? support : await readSupport();
    const page = candidates.slice(0, pageLimit).map(candidate => ({
      ...candidate,
      ...JSON.parse(candidate.link.discriminator) as { locator: Record<string, unknown>; relation: string },
    }));
    const states = await readEvidenceStates(tx, evidenceContract, page.map(candidate => ({ targetUid: candidate.link.target, locator: candidate.locator, assertion: candidate.assertion })), selector, selectedSupport);
    const staleAssertions = [...new Set(page.flatMap((candidate, index) => {
      const state = states[index]!;
      return state.historicalValidity !== 'invalid' && state.availability === 'available'
        && evidenceApplicability(state, candidate.link.target_kind, selectedSupport?.kind) === 'stale'
        ? [candidate.assertion.id] : [];
    }))];
    const supersededByCurrent = new Set<string>();
    if (staleAssertions.length > 0 && selectedSupport !== undefined && 'edgeKind' in selectedSupport) {
      const here = selectedSupport.direction === 'from' ? 'from_node' : 'to_node';
      const there = selectedSupport.direction === 'from' ? 'to_node' : 'from_node';
      const parentSpecs: { edge: string; parent_is_from: boolean }[] = [];
      const seenSpec = new Set<string>();
      const addSpec = (edge: string, parent_is_from: boolean): void => {
        const specKey = `${edge}:${String(parent_is_from)}`;
        if (!seenSpec.has(specKey)) { seenSpec.add(specKey); parentSpecs.push({ edge, parent_is_from }); }
      };
      for (const vertex of evidenceContract.vertex) {
        for (const keyEdge of vertex.keyEdges ?? []) addSpec(keyEdge.edge, keyEdge.direction === 'to');
      }
      for (const binding of (await readManifest())?.semanticBindings?.values() ?? []) {
        for (const [edgeRole, edgeDecl] of Object.entries(binding.edges ?? {})) {
          if (edgeRole === 'repository' || edgeRole === 'directory' || edgeRole === 'parent') {
            addSpec(edgeDecl.kind, edgeDecl.direction === 'to');
          } else if (edgeRole === 'contains') {
            addSpec(edgeDecl.kind, edgeDecl.direction === 'from');
          }
        }
      }
      const { rows: siblings } = await tx.query<{ assertion_uid: string; link_target: string; sibling_target_uid: string }>(`
        WITH RECURSIVE parent_spec AS (
          SELECT e.id AS entity_id, x.parent_is_from
          FROM jsonb_to_recordset($3::jsonb) x(edge text, parent_is_from boolean)
          JOIN entity e ON e.name = x.edge AND e.sort = 'edge'
        ),
        pairs AS (
          SELECT DISTINCT a.uid::text AS assertion_uid, stale_e.to_node::text AS link_target, other_n.uid::text AS sibling_target_uid,
            old_sup.${there} AS old_source, new_sup.${there} AS new_source
          FROM unnest($1::uuid[]) wanted(uid)
          JOIN node a ON a.uid = wanted.uid
          JOIN edge stale_e ON stale_e.from_node = a.id AND stale_e.entity_id = (SELECT id FROM entity WHERE name = 'system.assertion-evidence')
          JOIN edge other_e ON other_e.from_node = a.id AND other_e.entity_id = stale_e.entity_id AND other_e.to_node <> stale_e.to_node
          JOIN node other_n ON other_n.id = other_e.to_node
          JOIN entity sup_k ON sup_k.name = $2 AND sup_k.sort = 'edge'
          JOIN edge old_sup ON old_sup.entity_id = sup_k.id AND old_sup.${here} = stale_e.to_node
          JOIN edge new_sup ON new_sup.entity_id = sup_k.id AND new_sup.${here} = other_e.to_node
          WHERE stale_e.discriminator NOT LIKE '{%' OR other_e.discriminator NOT LIKE '{%'
             OR (coalesce((stale_e.discriminator::jsonb)->'index', '0'::jsonb) = coalesce((other_e.discriminator::jsonb)->'index', '0'::jsonb)
             AND coalesce(stale_e.discriminator::jsonb->>'relation', 'supports') = coalesce(other_e.discriminator::jsonb->>'relation', 'supports'))
        ),
        ancestors(root_id, ancestor_id, depth, path) AS (
          SELECT DISTINCT new_source, new_source, 0, ARRAY[new_source] FROM pairs
          UNION ALL
          SELECT anc.root_id,
            CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END,
            anc.depth + 1,
            anc.path || CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END
          FROM ancestors anc
          JOIN parent_spec ps ON TRUE
          JOIN edge pe ON pe.entity_id = ps.entity_id
            AND ((ps.parent_is_from AND pe.to_node = anc.ancestor_id) OR (NOT ps.parent_is_from AND pe.from_node = anc.ancestor_id))
          WHERE anc.depth < 8
            AND NOT (CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END = ANY(anc.path))
        )
        SELECT DISTINCT p.assertion_uid, p.link_target, p.sibling_target_uid
        FROM pairs p
        JOIN ancestors anc ON anc.root_id = p.new_source AND anc.ancestor_id = p.old_source
      `, [staleAssertions, selectedSupport.edgeKind, JSON.stringify(parentSpecs)]);
      if (siblings.length > 0) {
        const uniqueTargets = [...new Set(siblings.map(row => row.sibling_target_uid))];
        const siblingStates = await readEvidenceStates(tx, evidenceContract, uniqueTargets.map(targetUid => ({
          targetUid, locator: null, assertion: { operation: 'assert', validTo: null },
        })), selector, selectedSupport);
        const currentTargets = new Set(uniqueTargets.filter((_, index) => {
          const st = siblingStates[index]!;
          return st.currentApplicability === 'current' && st.availability === 'available';
        }));
        for (const row of siblings) {
          if (currentTargets.has(row.sibling_target_uid)) {
            supersededByCurrent.add(`${row.assertion_uid}:${row.link_target}`);
          }
        }
      }
    }
    const rows: StaleEvidence[] = [];
    for (const [index, candidate] of page.entries()) {
      const state = states[index]!;
      const { link } = candidate;
      const applicability = evidenceApplicability(state, link.target_kind, selectedSupport?.kind);
      if (applicability === undefined) continue;
      if (applicability === 'stale' && supersededByCurrent.has(`${candidate.assertion.id}:${String(link.to_node)}`)) continue;
      rows.push({ kind: link.kind, key: candidate.key, opinion: candidate.assertion.id, producer: candidate.assertion.source,
        evidence: { target: { kind: link.target_kind, uid: link.target, key: link.target_key }, locator: candidate.locator, relation: candidate.relation },
        reason: applicability === 'stale' ? 'the immutable evidence no longer supports the current source' : state.issues.join('; ') || 'current evidence support is unavailable', applicability, state });
    }
    return { rows, ...(candidates.length > pageLimit ? { next: page.at(-1)!.link.cursor } : {}) };
  }));
}

export interface EvidenceProblemsSummary {
  readonly unavailable: number;
  readonly stale: number;
  readonly dismissed: number;
}

export type EvidenceFindingEntry =
  | { readonly kind: 'unavailable'; readonly identity: string; readonly finding: StaleEvidence }
  | { readonly kind: 'stale'; readonly identity: string; readonly count: number; readonly finding: StaleEvidence };

export interface EvidenceFindingsPage {
  readonly total: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly items: readonly EvidenceFindingEntry[];
}

interface ClassifiedCandidate {
  readonly link: CurrentEvidenceLink;
  readonly key: Record<string, unknown>;
  readonly assertion: StoredAssertion;
  readonly locator: Record<string, unknown>;
  readonly relation: string;
  readonly applicability: 'stale' | 'unavailable';
  readonly state?: import('./evidence-read.js').EvidenceState;
}

function unavailableIdentityOf(candidate: Pick<ClassifiedCandidate, 'link' | 'key' | 'assertion' | 'locator' | 'relation'>): string {
  const evidence = {
    target: { kind: candidate.link.target_kind, uid: candidate.link.target, key: candidate.link.target_key },
    locator: candidate.locator,
    relation: candidate.relation,
  };
  return `${candidate.link.kind}:${JSON.stringify(candidate.key)}:opinion:${candidate.assertion.id}:${JSON.stringify(evidence)}`;
}

function staleGroupKeyOf(candidate: Pick<ClassifiedCandidate, 'link' | 'key'>): string {
  return `${candidate.link.kind}:${JSON.stringify(candidate.key)}`;
}

export interface ClassifiedEvidenceIndex {
  readonly now: string;
  readonly selector: { readonly validAt: string; readonly recordedAt: string; readonly contexts: number[] };
  readonly evidenceContract: GraphContract;
  readonly support: Awaited<ReturnType<typeof import('./evidence-support.js').evidenceSupportRoles>>;
  readonly unavailable: readonly { readonly identity: string; readonly candidate: ClassifiedCandidate }[];
  readonly staleGroups: readonly { readonly identity: string; readonly groupKey: string; readonly count: number; readonly first: ClassifiedCandidate }[];
}

async function collectClassifiedEvidence(
  tx: SqlExecutor,
  contract: GraphContract,
  manifest: Pick<KindsManifest, 'semanticBindings'> | undefined,
): Promise<ClassifiedEvidenceIndex> {
  return await withSpan('graph.evidence.classify', {}, async () => {
  const { readPublishedManifest } = await import('./manifest-publication.js');
  const { evidenceSupportRoles } = await import('./evidence-support.js');
  const { readEvidenceStates } = await import('./evidence-read.js');
  const now = new Date((await tx.query<{ now: string | Date }>('SELECT transaction_timestamp() AS now')).rows[0]!.now).toISOString();
  const selector = { validAt: now, recordedAt: now, contexts: [1] };
  const resolvedManifest = manifest ?? await readPublishedManifest(tx);
  const support = evidenceSupportRoles(resolvedManifest?.semanticBindings);
  const evidenceContract = withAssertionContract(contract);
  const targets = await currentEvidenceTargets(tx, now);
  if (targets.length === 0) return { now, selector, evidenceContract, support, unavailable: [], staleGroups: [] };
  const targetStates = await readEvidenceStates(tx, evidenceContract, targets.map(target => ({
    targetUid: target.uid, locator: null, assertion: { operation: 'assert', validTo: null },
  })), selector, support, { includeMixedSupportTargets: true });
  const targetInfo = new Map<string, { target: { id: string; uid: string; kind: string }; applicability: 'stale' | 'unavailable'; state: import('./evidence-read.js').EvidenceState; mixed: boolean }>();
  const staleTargets: { id: string; uid: string; kind: string }[] = [];
  for (const [index, target] of targets.entries()) {
    const state = targetStates[index]!;
    const applicability = evidenceApplicability(state, target.kind, support?.kind);
    if (applicability === undefined) continue;
    targetInfo.set(target.id, { target, applicability, state, mixed: false });
    if (applicability === 'stale') staleTargets.push(target);
  }
  if (targetInfo.size === 0) return { now, selector, evidenceContract, support, unavailable: [], staleGroups: [] };
  if (staleTargets.length > 0 && support !== undefined && 'edgeKind' in support) {
    // Only stale targets that also carry at least one active support edge can be mixed-support targets.
    const hereCol = support.direction === 'from' ? 'from_node' : 'to_node';
    const { rows: activeSupportTargets } = await tx.query<{ target_id: string }>(`
      SELECT DISTINCT e.${hereCol}::text AS target_id
      FROM unnest($1::bigint[]) wanted(id)
      JOIN edge e ON e.${hereCol} = wanted.id AND e.entity_id = (SELECT id FROM entity WHERE name = $2 AND sort = 'edge')
      JOIN assertion_edge_subject aes ON aes.edge_id = e.id
      JOIN assertion a ON a.assertion_id = aes.assertion_id
        AND a.property = '$exists' AND a.operation = 'assert'
        AND a.recorded_at <= $3::timestamptz AND a.valid_from <= $3::timestamptz
        AND (a.valid_to IS NULL OR a.valid_to > $3::timestamptz)
      WHERE NOT EXISTS (
        SELECT 1 FROM assertion_edge_subject r_aes
        JOIN assertion r ON r.assertion_id = r_aes.assertion_id
        WHERE r_aes.edge_id = e.id AND r.property = '$exists' AND r.operation = 'retract'
          AND r.recorded_at <= $3::timestamptz AND r.valid_from <= $3::timestamptz
          AND r.recorded_sequence > a.recorded_sequence
      )
    `, [staleTargets.map(target => target.id), support.edgeKind, now]);
    if (activeSupportTargets.length > 0) {
      const candidateIds = new Set(activeSupportTargets.map(row => row.target_id));
      const mixedCheckTargets = staleTargets.filter(target => candidateIds.has(target.id));
      const plainStates = await readEvidenceStates(tx, evidenceContract, mixedCheckTargets.map(target => ({
        targetUid: target.uid, locator: null, assertion: { operation: 'assert', validTo: null },
      })), selector, support, { includeMixedSupportTargets: false });
      for (const [index, target] of mixedCheckTargets.entries()) {
        if (evidenceApplicability(plainStates[index]!, target.kind, support?.kind) === undefined) {
          targetInfo.get(target.id)!.mixed = true;
        }
      }
    }
  }
  const possibleTargets = [...targetInfo.keys()];
  const declarations = {
    vertex: new Map(contract.vertex.map(kind => [kind.name, new Set(['$exists', ...kind.fields.map(field => field.name).filter(field => !kind.key.includes(field))])])),
    edge: new Map(contract.edge.map(kind => [kind.name, new Set(['$exists', ...kind.fields.map(field => field.name)])])),
  };
  const disputeAnchorsAbsent = (await tx.query<{ absent: boolean }>(`SELECT NOT ${edgeKindPresentSql('system.dispute-anchor')} AS absent`)).rows[0]?.absent === true;
  const rawCandidates: { link: CurrentEvidenceLink; key: Record<string, unknown>; assertion: StoredAssertion; locator: Record<string, unknown>; relation: string }[] = [];
  const batchSize = 20_000;
  let after: EvidencePosition | undefined;
  while (true) {
    const links = await currentEvidenceLinks(tx, after, batchSize, now, possibleTargets);
    const possible = links.filter(link => declarations[link.sort].get(link.kind)?.has(link.property));
    const requested = new Map<string, { sort: CurrentEvidenceLink['sort']; kind: string; fields: Set<string>; subjectIds: Set<number> }>();
    for (const link of possible) {
      const requestKey = `${link.sort}:${link.kind}`;
      let request = requested.get(requestKey);
      if (request === undefined) {
        request = { sort: link.sort, kind: link.kind, fields: new Set(), subjectIds: new Set() };
        requested.set(requestKey, request);
      }
      request.fields.add(link.property);
      request.subjectIds.add(link.subject_id);
    }
    const requests = [...requested.values()].map(request => ({ ...request, fields: [...request.fields], subjectIds: [...request.subjectIds] }));
    const batches = requests.length === 0 ? [] : await readKindsAssertions(tx, requests, {
      contract, ...selector, currentValues: true, includeEvidence: false, existenceValuesOnly: true,
      ...(disputeAnchorsAbsent ? { disputeAnchorsAbsent: true as const } : {}),
    }, 'values');
    const active = new Map<string, { key: Record<string, unknown>; assertion: StoredAssertion }>();
    for (const [index, records] of batches.entries()) for (const record of records) {
      const key = requests[index]!.sort === 'vertex' ? record.key : { from: record.from, to: record.to, discriminator: record.discriminator };
      for (const assertion of record.assertions) {
        if (assertion.active && record.activeSources.includes(assertion.source)) active.set(assertion.id, { key, assertion });
      }
    }
    for (const link of possible) {
      const entry = active.get(link.assertion_uid);
      if (entry === undefined) continue;
      const parsed = JSON.parse(link.discriminator) as { locator: Record<string, unknown>; relation: string };
      rawCandidates.push({ link, ...entry, locator: parsed.locator, relation: parsed.relation });
    }
    if (links.length < batchSize) break;
    after = links.at(-1);
  }
  if (rawCandidates.length === 0) return { now, selector, evidenceContract, support, unavailable: [], staleGroups: [] };

  const mixedCandidates: typeof rawCandidates = [];
  const classified: ClassifiedCandidate[] = [];
  for (const candidate of rawCandidates) {
    const info = targetInfo.get(String(candidate.link.to_node));
    if (info === undefined) continue;
    if (info.mixed) {
      mixedCandidates.push(candidate);
    } else {
      classified.push({ ...candidate, applicability: info.applicability, state: info.state });
    }
  }
  if (mixedCandidates.length > 0) {
    const mixedStates = await readEvidenceStates(tx, evidenceContract, mixedCandidates.map(candidate => ({
      targetUid: candidate.link.target, locator: candidate.locator, assertion: candidate.assertion,
    })), selector, support);
    for (const [index, candidate] of mixedCandidates.entries()) {
      const state = mixedStates[index]!;
      const applicability = evidenceApplicability(state, candidate.link.target_kind, support?.kind);
      if (applicability !== undefined) classified.push({ ...candidate, applicability, state });
    }
  }

  const staleAssertions = [...new Set(classified.flatMap(candidate => {
    const state = candidate.state;
    return candidate.applicability === 'stale' && state?.historicalValidity !== 'invalid' && state?.availability === 'available'
      ? [candidate.assertion.id] : [];
  }))];
  const supersededByCurrent = new Set<string>();
  if (staleAssertions.length > 0 && support !== undefined && 'edgeKind' in support) {
    const here = support.direction === 'from' ? 'from_node' : 'to_node';
    const there = support.direction === 'from' ? 'to_node' : 'from_node';
    const parentSpecs: { edge: string; parent_is_from: boolean }[] = [];
    const seenSpec = new Set<string>();
    const addSpec = (edge: string, parent_is_from: boolean): void => {
      const specKey = `${edge}:${String(parent_is_from)}`;
      if (!seenSpec.has(specKey)) { seenSpec.add(specKey); parentSpecs.push({ edge, parent_is_from }); }
    };
    for (const vertex of evidenceContract.vertex) {
      for (const keyEdge of vertex.keyEdges ?? []) addSpec(keyEdge.edge, keyEdge.direction === 'to');
    }
    for (const binding of resolvedManifest?.semanticBindings?.values() ?? []) {
      for (const [edgeRole, edgeDecl] of Object.entries(binding.edges ?? {})) {
        if (edgeRole === 'repository' || edgeRole === 'directory' || edgeRole === 'parent') {
          addSpec(edgeDecl.kind, edgeDecl.direction === 'to');
        } else if (edgeRole === 'contains') {
          addSpec(edgeDecl.kind, edgeDecl.direction === 'from');
        }
      }
    }
    const { rows: siblings } = await tx.query<{ assertion_uid: string; link_target: string; sibling_target_uid: string }>(`
      WITH RECURSIVE parent_spec AS (
        SELECT e.id AS entity_id, x.parent_is_from
        FROM jsonb_to_recordset($3::jsonb) x(edge text, parent_is_from boolean)
        JOIN entity e ON e.name = x.edge AND e.sort = 'edge'
      ),
      multi_evidence AS MATERIALIZED (
        SELECT DISTINCT a.uid::text AS assertion_uid, stale_e.to_node AS stale_target, other_e.to_node AS other_target
        FROM unnest($1::uuid[]) wanted(uid)
        JOIN node a ON a.uid = wanted.uid
        JOIN edge stale_e ON stale_e.from_node = a.id AND stale_e.entity_id = (SELECT id FROM entity WHERE name = 'system.assertion-evidence')
        JOIN edge other_e ON other_e.from_node = a.id AND other_e.entity_id = stale_e.entity_id AND other_e.to_node <> stale_e.to_node
        WHERE stale_e.discriminator NOT LIKE '{%' OR other_e.discriminator NOT LIKE '{%'
           OR (coalesce((stale_e.discriminator::jsonb)->'index', '0'::jsonb) = coalesce((other_e.discriminator::jsonb)->'index', '0'::jsonb)
           AND coalesce(stale_e.discriminator::jsonb->>'relation', 'supports') = coalesce(other_e.discriminator::jsonb->>'relation', 'supports'))
      ),
      pairs AS (
        SELECT DISTINCT me.assertion_uid, me.stale_target::text AS link_target, other_n.uid::text AS sibling_target_uid,
          old_sup.${there} AS old_source, new_sup.${there} AS new_source
        FROM multi_evidence me
        JOIN node other_n ON other_n.id = me.other_target
        JOIN entity sup_k ON sup_k.name = $2 AND sup_k.sort = 'edge'
        JOIN edge old_sup ON old_sup.entity_id = sup_k.id AND old_sup.${here} = me.stale_target
        JOIN edge new_sup ON new_sup.entity_id = sup_k.id AND new_sup.${here} = me.other_target
      ),
      ancestors(root_id, ancestor_id, depth, path) AS (
        SELECT DISTINCT new_source, new_source, 0, ARRAY[new_source] FROM pairs
        UNION ALL
        SELECT anc.root_id,
          CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END,
          anc.depth + 1,
          anc.path || CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END
        FROM ancestors anc
        JOIN parent_spec ps ON TRUE
        JOIN edge pe ON pe.entity_id = ps.entity_id
          AND ((ps.parent_is_from AND pe.to_node = anc.ancestor_id) OR (NOT ps.parent_is_from AND pe.from_node = anc.ancestor_id))
        WHERE anc.depth < 8
          AND NOT (CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END = ANY(anc.path))
      )
      SELECT DISTINCT p.assertion_uid, p.link_target, p.sibling_target_uid
      FROM pairs p
      JOIN ancestors anc ON anc.root_id = p.new_source AND anc.ancestor_id = p.old_source
    `, [staleAssertions, support.edgeKind, JSON.stringify(parentSpecs)]);
    if (siblings.length > 0) {
      const uniqueTargets = [...new Set(siblings.map(row => row.sibling_target_uid))];
      const siblingStates = await readEvidenceStates(tx, evidenceContract, uniqueTargets.map(targetUid => ({
        targetUid, locator: null, assertion: { operation: 'assert', validTo: null },
      })), selector, support);
      const currentTargets = new Set(uniqueTargets.filter((_, index) => {
        const st = siblingStates[index]!;
        return st.currentApplicability === 'current' && st.availability === 'available';
      }));
      for (const row of siblings) {
        if (currentTargets.has(row.sibling_target_uid)) {
          supersededByCurrent.add(`${row.assertion_uid}:${row.link_target}`);
        }
      }
    }
  }

  const unavailable: { identity: string; candidate: ClassifiedCandidate }[] = [];
  const staleMap = new Map<string, { identity: string; groupKey: string; count: number; first: ClassifiedCandidate }>();
  for (const candidate of classified) {
    if (candidate.applicability === 'stale') {
      if (supersededByCurrent.has(`${candidate.assertion.id}:${String(candidate.link.to_node)}`)) continue;
      const groupKey = staleGroupKeyOf(candidate);
      const existing = staleMap.get(groupKey);
      if (existing === undefined) {
        staleMap.set(groupKey, { identity: `${groupKey}:stale`, groupKey, count: 1, first: candidate });
      } else {
        existing.count += 1;
      }
      continue;
    }
    unavailable.push({ identity: unavailableIdentityOf(candidate), candidate });
  }
  unavailable.sort((a, b) => byCodePoint(a.identity, b.identity));
  const staleGroups = [...staleMap.values()].sort((a, b) => byCodePoint(a.identity, b.identity));
  return { now, selector, evidenceContract, support, unavailable, staleGroups };
  });
}

/** Read and classify current evidence once per revision so summary, group paging and targeted lookup share one scan. */
export async function readClassifiedEvidenceIndex(
  owner: DatabaseOwner,
  contract: GraphContract,
  options: { readonly manifest?: Pick<KindsManifest, 'semanticBindings'> } = {},
): Promise<ClassifiedEvidenceIndex> {
  return await withSpan('graph.vanishedCurrentEvidence', {}, async () => await owner.transaction('snapshot', async tx =>
    await collectClassifiedEvidence(tx, contract, options.manifest),
  ));
}

/** Compute exact summary counts from a pre-classified evidence index without touching PostgreSQL. */
export function summarizeClassifiedEvidence(
  collected: ClassifiedEvidenceIndex,
  options: { readonly dismissed?: ReadonlySet<string>; readonly ruleId?: string } = {},
): EvidenceProblemsSummary {
  const ruleId = options.ruleId ?? 'evidence-applicability';
  const dismissed = options.dismissed ?? new Set<string>();
  let unavailable = 0;
  let stale = 0;
  let dismissedCount = 0;
  for (const item of collected.unavailable) {
    if (dismissed.has(`${ruleId}\u0000${item.identity}`)) dismissedCount += 1;
    else unavailable += 1;
  }
  for (const group of collected.staleGroups) {
    if (dismissed.has(`${ruleId}\u0000${group.identity}`)) dismissedCount += 1;
    else stale += 1;
  }
  return { unavailable, stale, dismissed: dismissedCount };
}

/** Page one slice from a pre-classified evidence index, running readEvidenceStates only for the returned slice. */
export async function pageClassifiedEvidence(
  owner: DatabaseOwner,
  collected: ClassifiedEvidenceIndex,
  options: {
    readonly dismissed?: ReadonlySet<string>;
    readonly ruleId?: string;
    readonly offset: number;
    readonly limit: number;
    readonly kind?: 'unavailable' | 'stale';
  },
): Promise<EvidenceFindingsPage> {
  const ruleId = options.ruleId ?? 'evidence-applicability';
  const dismissed = options.dismissed ?? new Set<string>();
  type Slot =
    | { readonly kind: 'unavailable'; readonly identity: string; readonly candidate: ClassifiedCandidate }
    | { readonly kind: 'stale'; readonly identity: string; readonly count: number; readonly candidate: ClassifiedCandidate };
  const unavailableSlots: Slot[] = options.kind === 'stale' ? [] : collected.unavailable
    .filter(item => !dismissed.has(`${ruleId}\u0000${item.identity}`))
    .map(item => ({ kind: 'unavailable', identity: item.identity, candidate: item.candidate }));
  const staleSlots: Slot[] = options.kind === 'unavailable' ? [] : collected.staleGroups
    .filter(group => !dismissed.has(`${ruleId}\u0000${group.identity}`))
    .map(group => ({ kind: 'stale', identity: group.identity, count: group.count, candidate: group.first }));
  const ordered = [...unavailableSlots, ...staleSlots];
  const total = ordered.length;
  const slice = ordered.slice(options.offset, options.offset + options.limit);
  if (slice.length === 0) {
    return { total, offset: options.offset, limit: options.limit, hasMore: false, items: [] };
  }
  return await withSpan('graph.vanishedCurrentEvidence.page', {}, async () => await owner.transaction('snapshot', async tx => {
    const { readEvidenceStates } = await import('./evidence-read.js');
    const states = await readEvidenceStates(tx, collected.evidenceContract, slice.map(slot => ({
      targetUid: slot.candidate.link.target,
      locator: slot.candidate.locator,
      assertion: slot.candidate.assertion,
    })), collected.selector, collected.support);
    const items: EvidenceFindingEntry[] = slice.map((slot, index) => {
      const state = states[index]!;
      const { link, key, assertion, locator, relation } = slot.candidate;
      const finding: StaleEvidence = {
        kind: link.kind, key, opinion: assertion.id, producer: assertion.source,
        evidence: { target: { kind: link.target_kind, uid: link.target, key: link.target_key }, locator, relation },
        reason: slot.kind === 'stale' ? 'the immutable evidence no longer supports the current source' : state.issues.join('; ') || 'current evidence support is unavailable',
        applicability: slot.kind, state,
      };
      return slot.kind === 'stale'
        ? { kind: 'stale', identity: slot.identity, count: slot.count, finding }
        : { kind: 'unavailable', identity: slot.identity, finding };
    });
    return { total, offset: options.offset, limit: options.limit, hasMore: options.offset + slice.length < total, items };
  }));
}

/** Targeted lookup of one finding from a pre-classified evidence index without re-scanning the graph. */
export async function findClassifiedEvidenceByIdentity(
  owner: DatabaseOwner,
  collected: ClassifiedEvidenceIndex,
  identity: string,
): Promise<EvidenceFindingEntry | undefined> {
  const matched = identity.endsWith(':stale')
    ? (() => {
        const group = collected.staleGroups.find(item => item.identity === identity);
        return group === undefined ? undefined : { kind: 'stale' as const, identity: group.identity, count: group.count, candidate: group.first };
      })()
    : (() => {
        const item = collected.unavailable.find(entry => entry.identity === identity);
        return item === undefined ? undefined : { kind: 'unavailable' as const, identity: item.identity, candidate: item.candidate };
      })();
  if (matched === undefined) return undefined;
  return await withSpan('graph.vanishedCurrentEvidence.find', {}, async () => await owner.transaction('snapshot', async tx => {
    const { readEvidenceStates } = await import('./evidence-read.js');
    const [state] = await readEvidenceStates(tx, collected.evidenceContract, [{
      targetUid: matched.candidate.link.target,
      locator: matched.candidate.locator,
      assertion: matched.candidate.assertion,
    }], collected.selector, collected.support);
    const { link, key, assertion, locator, relation } = matched.candidate;
    const finding: StaleEvidence = {
      kind: link.kind, key, opinion: assertion.id, producer: assertion.source,
      evidence: { target: { kind: link.target_kind, uid: link.target, key: link.target_key }, locator, relation },
      reason: matched.kind === 'stale' ? 'the immutable evidence no longer supports the current source' : state!.issues.join('; ') || 'current evidence support is unavailable',
      applicability: matched.kind, state: state!,
    };
    return matched.kind === 'stale'
      ? { kind: 'stale', identity: matched.identity, count: matched.count, finding }
      : { kind: 'unavailable', identity: matched.identity, finding };
  }));
}

/** Deterministic paged read of evidence-applicability rows: unavailable first, then stale, full proof only on the slice. */
export async function pageEvidenceFindings(
  owner: DatabaseOwner,
  contract: GraphContract,
  options: {
    readonly manifest?: Pick<KindsManifest, 'semanticBindings'>;
    readonly dismissed?: ReadonlySet<string>;
    readonly ruleId?: string;
    readonly offset: number;
    readonly limit: number;
    readonly kind?: 'unavailable' | 'stale';
  },
): Promise<EvidenceFindingsPage> {
  const ruleId = options.ruleId ?? 'evidence-applicability';
  const dismissed = options.dismissed ?? new Set<string>();
  return await withSpan('graph.vanishedCurrentEvidence', {}, async () => await owner.transaction('snapshot', async tx => {
    const { readEvidenceStates } = await import('./evidence-read.js');
    const collected = await collectClassifiedEvidence(tx, contract, options.manifest);
    type Slot =
      | { readonly kind: 'unavailable'; readonly identity: string; readonly candidate: ClassifiedCandidate }
      | { readonly kind: 'stale'; readonly identity: string; readonly count: number; readonly candidate: ClassifiedCandidate };
    const unavailableSlots: Slot[] = options.kind === 'stale' ? [] : collected.unavailable
      .filter(item => !dismissed.has(`${ruleId}\u0000${item.identity}`))
      .sort((a, b) => byCodePoint(a.identity, b.identity))
      .map(item => ({ kind: 'unavailable', identity: item.identity, candidate: item.candidate }));
    const staleSlots: Slot[] = options.kind === 'unavailable' ? [] : collected.staleGroups
      .filter(group => !dismissed.has(`${ruleId}\u0000${group.identity}`))
      .sort((a, b) => byCodePoint(a.identity, b.identity))
      .map(group => ({ kind: 'stale', identity: group.identity, count: group.count, candidate: group.first }));
    const ordered = [...unavailableSlots, ...staleSlots];
    const total = ordered.length;
    const slice = ordered.slice(options.offset, options.offset + options.limit);
    if (slice.length === 0) {
      return { total, offset: options.offset, limit: options.limit, hasMore: false, items: [] };
    }
    const states = await readEvidenceStates(tx, collected.evidenceContract, slice.map(slot => ({
      targetUid: slot.candidate.link.target,
      locator: slot.candidate.locator,
      assertion: slot.candidate.assertion,
    })), collected.selector, collected.support);
    const items: EvidenceFindingEntry[] = slice.map((slot, index) => {
      const state = states[index]!;
      const { link, key, assertion, locator, relation } = slot.candidate;
      const finding: StaleEvidence = {
        kind: link.kind, key, opinion: assertion.id, producer: assertion.source,
        evidence: { target: { kind: link.target_kind, uid: link.target, key: link.target_key }, locator, relation },
        reason: slot.kind === 'stale' ? 'the immutable evidence no longer supports the current source' : state.issues.join('; ') || 'current evidence support is unavailable',
        applicability: slot.kind, state,
      };
      return slot.kind === 'stale'
        ? { kind: 'stale', identity: slot.identity, count: slot.count, finding }
        : { kind: 'unavailable', identity: slot.identity, finding };
    });
    return { total, offset: options.offset, limit: options.limit, hasMore: options.offset + slice.length < total, items };
  }));
}

/** Targeted lookup of a single evidence-applicability finding by its identity (for dismiss / create-task). */
export async function findEvidenceFindingByIdentity(
  owner: DatabaseOwner,
  contract: GraphContract,
  options: {
    readonly manifest?: Pick<KindsManifest, 'semanticBindings'>;
    readonly identity: string;
  },
): Promise<EvidenceFindingEntry | undefined> {
  return await withSpan('graph.vanishedCurrentEvidence', {}, async () => await owner.transaction('snapshot', async tx => {
    const { readEvidenceStates } = await import('./evidence-read.js');
    const collected = await collectClassifiedEvidence(tx, contract, options.manifest);
    const matched = options.identity.endsWith(':stale')
      ? (() => {
          const group = collected.staleGroups.find(item => item.identity === options.identity);
          return group === undefined ? undefined : { kind: 'stale' as const, identity: group.identity, count: group.count, candidate: group.first };
        })()
      : (() => {
          const item = collected.unavailable.find(entry => entry.identity === options.identity);
          return item === undefined ? undefined : { kind: 'unavailable' as const, identity: item.identity, candidate: item.candidate };
        })();
    if (matched === undefined) return undefined;
    const [state] = await readEvidenceStates(tx, collected.evidenceContract, [{
      targetUid: matched.candidate.link.target,
      locator: matched.candidate.locator,
      assertion: matched.candidate.assertion,
    }], collected.selector, collected.support);
    const { link, key, assertion, locator, relation } = matched.candidate;
    const finding: StaleEvidence = {
      kind: link.kind, key, opinion: assertion.id, producer: assertion.source,
      evidence: { target: { kind: link.target_kind, uid: link.target, key: link.target_key }, locator, relation },
      reason: matched.kind === 'stale' ? 'the immutable evidence no longer supports the current source' : state!.issues.join('; ') || 'current evidence support is unavailable',
      applicability: matched.kind, state: state!,
    };
    return matched.kind === 'stale'
      ? { kind: 'stale', identity: matched.identity, count: matched.count, finding }
      : { kind: 'unavailable', identity: matched.identity, finding };
  }));
}
