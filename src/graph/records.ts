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
  if (state.historicalValidity === 'invalid') return 'unavailable';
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
  readonly support_edge_id: string | null;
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

async function currentEvidenceTargets(tx: SqlExecutor, now: string, evidenceEid?: string): Promise<{ id: string; uid: string; kind: string }[]> {
  return await withSpan('graph.currentEvidence.targets', {}, async span => {
    const eid = evidenceEid ?? (await tx.query<{ id: string }>(`SELECT id::text FROM entity WHERE name='system.assertion-evidence'`)).rows[0]?.id;
    if (eid === undefined) {
      span.setAttribute('graph.evidence.targets', 0);
      return [];
    }
    const { rows } = await tx.query<{ id: string; uid: string; kind: string }>(`
      WITH RECURSIVE distinct_targets(to_node) AS (
        (SELECT e.to_node FROM edge e WHERE e.entity_id=$2::bigint ORDER BY e.to_node LIMIT 1)
        UNION ALL
        SELECT next_t.to_node
        FROM distinct_targets dt
        CROSS JOIN LATERAL (
          SELECT e.to_node FROM edge e
          WHERE e.entity_id=$2::bigint AND e.to_node>dt.to_node
          ORDER BY e.to_node LIMIT 1
        ) next_t
      )
      SELECT n.id::text,n.uid::text,k.name AS kind
      FROM distinct_targets dt
      JOIN LATERAL (SELECT n.id, n.uid, n.entity_id FROM node n WHERE n.id=dt.to_node OFFSET 0) n ON TRUE
      JOIN entity k ON k.id=n.entity_id
      WHERE EXISTS (
        SELECT 1
        FROM edge e
        CROSS JOIN LATERAL (
          SELECT 1 FROM assertion a
          WHERE a.assertion_id=e.from_node AND ${currentEvidenceAssertion}
          OFFSET 0
        ) a
        WHERE e.to_node=dt.to_node
          AND e.entity_id=$2::bigint
      )`, [now, eid]);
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
      SELECT e.uid,e.from_node,e.to_node,e.discriminator,e.context_id,e.support_edge_id,a.property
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
      links.from_node,links.to_node,links.discriminator,links.context_id,links.support_edge_id::text AS support_edge_id,links.property,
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
    const states = await readEvidenceStates(tx, evidenceContract, page.map(candidate => ({
      targetUid: candidate.link.target,
      locator: candidate.locator,
      assertion: candidate.assertion,
      supportEdgeId: candidate.link.support_edge_id,
    })), selector, selectedSupport);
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
      const { rows: siblings } = await tx.query<{
        assertion_uid: string;
        link_target: string;
        link_support_edge_id: string | null;
        sibling_target_uid: string;
        sibling_support_edge_id: string | null;
      }>(`
        WITH RECURSIVE parent_spec AS (
          SELECT e.id AS entity_id, x.parent_is_from
          FROM jsonb_to_recordset($3::jsonb) x(edge text, parent_is_from boolean)
          JOIN entity e ON e.name = x.edge AND e.sort = 'edge'
        ),
        pairs AS (
          SELECT DISTINCT a.uid::text AS assertion_uid, stale_e.to_node::text AS link_target,
            stale_e.support_edge_id::text AS link_support_edge_id,
            other_n.uid::text AS sibling_target_uid,
            other_e.support_edge_id::text AS sibling_support_edge_id,
            old_sup.${there} AS old_source, new_sup.${there} AS new_source
          FROM unnest($1::uuid[]) wanted(uid)
          JOIN node a ON a.uid = wanted.uid
          JOIN edge stale_e ON stale_e.from_node = a.id AND stale_e.entity_id = (SELECT id FROM entity WHERE name = 'system.assertion-evidence')
          JOIN edge other_e ON other_e.from_node = a.id AND other_e.entity_id = stale_e.entity_id
            AND (other_e.to_node <> stale_e.to_node OR stale_e.support_edge_id IS DISTINCT FROM other_e.support_edge_id)
          JOIN node other_n ON other_n.id = other_e.to_node
          JOIN entity sup_k ON sup_k.name = $2 AND sup_k.sort = 'edge'
          JOIN edge old_sup ON old_sup.entity_id = sup_k.id AND old_sup.${here} = stale_e.to_node
            AND (stale_e.support_edge_id IS NULL OR old_sup.id = stale_e.support_edge_id)
          JOIN edge new_sup ON new_sup.entity_id = sup_k.id AND new_sup.${here} = other_e.to_node
            AND (other_e.support_edge_id IS NULL OR new_sup.id = other_e.support_edge_id)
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
        SELECT DISTINCT p.assertion_uid, p.link_target, p.link_support_edge_id, p.sibling_target_uid, p.sibling_support_edge_id
        FROM pairs p
        JOIN ancestors anc ON anc.root_id = p.new_source AND anc.ancestor_id = p.old_source
      `, [staleAssertions, selectedSupport.edgeKind, JSON.stringify(parentSpecs)]);
      if (siblings.length > 0) {
        const siblingRequests = [...new Map(siblings.map(row => [`${row.sibling_target_uid}:${row.sibling_support_edge_id ?? ''}`, {
          targetUid: row.sibling_target_uid,
          locator: null,
          assertion: { operation: 'assert' as const, validTo: null },
          supportEdgeId: row.sibling_support_edge_id,
        }])).values()];
        const siblingStates = await readEvidenceStates(tx, evidenceContract, siblingRequests, selector, selectedSupport);
        const currentTargets = new Set(siblingRequests.filter((_, index) => {
          const st = siblingStates[index]!;
          return st.currentApplicability === 'current' && st.availability === 'available';
        }).map(request => `${request.targetUid}:${request.supportEdgeId ?? ''}`));
        for (const row of siblings) {
          if (currentTargets.has(`${row.sibling_target_uid}:${row.sibling_support_edge_id ?? ''}`)) {
            supersededByCurrent.add(`${row.assertion_uid}:${row.link_target}:${row.link_support_edge_id ?? ''}`);
          }
        }
      }
    }
    const reported: {
      candidate: typeof page[number];
      applicability: StaleEvidence['applicability'];
      state: StaleEvidence['state'];
    }[] = [];
    for (const [index, candidate] of page.entries()) {
      const state = states[index]!;
      const { link } = candidate;
      const applicability = evidenceApplicability(state, link.target_kind, selectedSupport?.kind);
      if (applicability === undefined) continue;
      if (applicability === 'stale' && supersededByCurrent.has(`${candidate.assertion.id}:${String(link.to_node)}:${link.support_edge_id ?? ''}`)) continue;
      reported.push({ candidate, applicability, state });
    }
    const boundSupportPairs = [...new Map(reported.flatMap(entry =>
      entry.candidate.link.support_edge_id === null
        ? []
        : [[entry.candidate.link.support_edge_id, { id: entry.candidate.link.support_edge_id, targetId: entry.candidate.link.to_node }]])).values()];
    const sourcesByEdgeId = await resolveBoundSupportSources(tx, contract, selectedSupport, boundSupportPairs);
    const rows: StaleEvidence[] = reported.map(({ candidate, applicability, state }) => {
      const { link } = candidate;
      const source = link.support_edge_id === null ? undefined : sourcesByEdgeId.get(link.support_edge_id);
      return {
        kind: link.kind, key: candidate.key, opinion: candidate.assertion.id, producer: candidate.assertion.source,
        evidence: {
          target: { kind: link.target_kind, uid: link.target, key: link.target_key },
          ...(source === undefined ? {} : { source }),
          locator: candidate.locator,
          relation: candidate.relation,
        },
        reason: applicability === 'stale' ? 'the immutable evidence no longer supports the current source' : state.issues.join('; ') || 'current evidence support is unavailable',
        applicability, state,
      };
    });
    return { rows, ...(candidates.length > pageLimit ? { next: page.at(-1)!.link.cursor } : {}) };
  }));
}

async function resolveBoundSupportSources(
  tx: SqlExecutor,
  contract: GraphContract,
  selectedSupport: import('./evidence-read.js').EvidenceSupport | import('./evidence-read.js').EvidenceSupportRoles | undefined,
  boundSupportPairs: readonly { readonly id: string; readonly targetId: number }[],
): Promise<Map<string, import('./contract.js').EntityRefDraft>> {
  const sourcesByEdgeId = new Map<string, import('./contract.js').EntityRefDraft>();
  if (boundSupportPairs.length === 0) return sourcesByEdgeId;
  return await withSpan('graph.evidence.boundSources', {}, async () => {
    const sourceQuery = selectedSupport !== undefined && 'edgeKind' in selectedSupport
      ? tx.query<{ edge_id: string; source_id: number; kind: string }>(
          `SELECT e.id::text AS edge_id,sn.id AS source_id,sk.name AS kind
           FROM edge e JOIN node sn ON sn.id=e.${selectedSupport.direction === 'from' ? 'to_node' : 'from_node'}
           JOIN entity sk ON sk.id=sn.entity_id
           WHERE e.id=ANY($1::bigint[])`,
          [boundSupportPairs.map(pair => pair.id)])
      : tx.query<{ edge_id: string; source_id: number; kind: string }>(
          `SELECT e.id::text AS edge_id,sn.id AS source_id,sk.name AS kind
           FROM jsonb_to_recordset($1::jsonb) req(id bigint, target_id bigint)
           JOIN edge e ON e.id=req.id
           JOIN node sn ON sn.id=CASE WHEN e.from_node=req.target_id THEN e.to_node ELSE e.from_node END
           JOIN entity sk ON sk.id=sn.entity_id`,
          [JSON.stringify(boundSupportPairs.map(pair => ({ id: pair.id, target_id: String(pair.targetId) })))]);
    const sourceEdges = (await sourceQuery).rows;
    if (sourceEdges.length === 0) return sourcesByEdgeId;
    const { storedReferencesByKind } = await import('./entity-references.js');
    const roots = new Map<string, Set<number>>();
    for (const row of sourceEdges) {
      let ids = roots.get(row.kind);
      if (ids === undefined) { ids = new Set(); roots.set(row.kind, ids); }
      ids.add(Number(row.source_id));
    }
    const resolved = await storedReferencesByKind(tx, contract, roots);
    for (const row of sourceEdges) {
      const ref = resolved.get(row.kind)?.get(Number(row.source_id));
      if (ref !== undefined) sourcesByEdgeId.set(row.edge_id, ref);
    }
    return sourcesByEdgeId;
  });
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

type ParsedEvidenceIdentity =
  | { readonly bucket: 'stale'; readonly kind: string; readonly key: Record<string, unknown> }
  | {
    readonly bucket: 'unavailable';
    readonly kind: string;
    readonly key: Record<string, unknown>;
    readonly opinion: string;
    readonly targetUid: string;
    readonly locator: Record<string, unknown>;
    readonly relation: string;
  };

function isUuid(value: string): boolean {
  if (value.length !== 36) return false;
  for (let i = 0; i < 36; i++) {
    const ch = value.charCodeAt(i);
    if (i === 8 || i === 13 || i === 18 || i === 23) {
      if (ch !== 45) return false;
      continue;
    }
    const hex = (ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 70) || (ch >= 97 && ch <= 102);
    if (!hex) return false;
  }
  return true;
}

function parseEvidenceIdentity(identity: string): ParsedEvidenceIdentity | undefined {
  if (identity.endsWith(':stale')) {
    const body = identity.slice(0, -':stale'.length);
    const colon = body.indexOf(':');
    if (colon <= 0) return undefined;
    try {
      const key = JSON.parse(body.slice(colon + 1)) as unknown;
      if (typeof key !== 'object' || key === null || Array.isArray(key)) return undefined;
      return { bucket: 'stale', kind: body.slice(0, colon), key: key as Record<string, unknown> };
    } catch { return undefined; }
  }
  let searchFrom = 0;
  while (true) {
    const markerPos = identity.indexOf(':opinion:', searchFrom);
    if (markerPos <= 0) return undefined;
    const uidStart = markerPos + ':opinion:'.length;
    const opinion = identity.slice(uidStart, uidStart + 36);
    if (identity[uidStart + 36] === ':' && isUuid(opinion)) {
      const prefix = identity.slice(0, markerPos);
      const colon = prefix.indexOf(':');
      if (colon <= 0) return undefined;
      try {
        const key = JSON.parse(prefix.slice(colon + 1)) as unknown;
        const evidence = JSON.parse(identity.slice(uidStart + 37)) as {
          target?: { uid?: unknown };
          locator?: unknown;
          relation?: unknown;
        };
        if (typeof key !== 'object' || key === null || Array.isArray(key)) return undefined;
        if (typeof evidence !== 'object' || evidence === null || typeof evidence.target?.uid !== 'string') return undefined;
        const locator = typeof evidence.locator === 'object' && evidence.locator !== null && !Array.isArray(evidence.locator)
          ? evidence.locator as Record<string, unknown>
          : {};
        const relation = typeof evidence.relation === 'string' ? evidence.relation : 'supports';
        return { bucket: 'unavailable', kind: prefix.slice(0, colon), key: key as Record<string, unknown>, opinion, targetUid: evidence.target.uid, locator, relation };
      } catch { return undefined; }
    }
    searchFrom = markerPos + 1;
  }
}

function parseDismissedEvidence(dismissed: ReadonlySet<string> | undefined, ruleId: string) {
  const stale: { kind: string; key: Record<string, unknown> }[] = [];
  const unavailable: { kind: string; key: Record<string, unknown>; opinion: string; target_uid: string; locator: Record<string, unknown>; relation: string }[] = [];
  if (dismissed === undefined || dismissed.size === 0) return { stale, unavailable };
  const prefix = `${ruleId}\u0000`;
  for (const id of dismissed) {
    if (!id.startsWith(prefix)) continue;
    const parsed = parseEvidenceIdentity(id.slice(prefix.length));
    if (parsed === undefined) continue;
    if (parsed.bucket === 'stale') stale.push({ kind: parsed.kind, key: parsed.key });
    else unavailable.push({ kind: parsed.kind, key: parsed.key, opinion: parsed.opinion, target_uid: parsed.targetUid, locator: parsed.locator, relation: parsed.relation });
  }
  return { stale, unavailable };
}

function collectParentSpecs(
  evidenceContract: GraphContract,
  resolvedManifest: Pick<KindsManifest, 'semanticBindings'> | undefined,
): { edge: string; parent_is_from: boolean }[] {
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
  return parentSpecs;
}

function declaredContractProps(contract: GraphContract): { sort: 'vertex' | 'edge'; kind: string; property: string }[] {
  const props: { sort: 'vertex' | 'edge'; kind: string; property: string }[] = [];
  for (const kind of contract.vertex) {
    props.push({ sort: 'vertex', kind: kind.name, property: '$exists' });
    for (const field of kind.fields) {
      if (!kind.key.includes(field.name)) props.push({ sort: 'vertex', kind: kind.name, property: field.name });
    }
  }
  for (const kind of contract.edge) {
    props.push({ sort: 'edge', kind: kind.name, property: '$exists' });
    for (const field of kind.fields) {
      props.push({ sort: 'edge', kind: kind.name, property: field.name });
    }
  }
  return props;
}

interface EvidenceSqlRow {
  readonly kind_bucket: 'unavailable' | 'stale' | null;
  readonly sort: 'vertex' | 'edge';
  readonly kind: string;
  readonly subject_key: Record<string, unknown>;
  readonly assertion_uid: string;
  readonly producer: string | null;
  readonly operation: 'assert' | 'retract';
  readonly valid_to: string | Date | null;
  readonly to_node: number;
  readonly support_edge_id: string | null;
  readonly target_uid: string;
  readonly target_kind: string;
  readonly target_key: Record<string, KeyValueDraft>;
  readonly discriminator: string;
  readonly stale_count: number;
}

interface EvidenceSqlSetup {
  readonly now: string;
  readonly selector: { readonly validAt: string; readonly recordedAt: string; readonly contexts: number[] };
  readonly evidenceContract: GraphContract;
  readonly support: Awaited<ReturnType<typeof import('./evidence-support.js').evidenceSupportRoles>>;
  readonly cte: string;
  readonly params: unknown[];
}

async function prepareEvidenceFindingsSql(
  tx: SqlExecutor,
  contract: GraphContract,
  options: {
    readonly manifest?: Pick<KindsManifest, 'semanticBindings'>;
    readonly dismissed?: ReadonlySet<string>;
    readonly ruleId?: string;
    readonly targetFilter?: ParsedEvidenceIdentity;
  },
): Promise<EvidenceSqlSetup | null> {
  return await withSpan('graph.evidence.prepare', {}, async () => {
  const { readPublishedManifest } = await import('./manifest-publication.js');
  const { evidenceSupportRoles } = await import('./evidence-support.js');
  const { readEvidenceTargetProfiles } = await import('./evidence-read.js');
  const snapshotRow = (await tx.query<{
    now: string | Date;
    has_merges: boolean;
    evidence_eid: string | null;
    subject_eid: string | null;
    source_eid: string | null;
    has_edge_subjects: boolean;
  }>(`
    SELECT
      transaction_timestamp() AS now,
      ${vertexKindPresentSql('system.merge')} AS has_merges,
      (SELECT id::text FROM entity WHERE name = 'system.assertion-evidence') AS evidence_eid,
      (SELECT id::text FROM entity WHERE name = 'system.assertion-subject') AS subject_eid,
      (SELECT id::text FROM entity WHERE name = 'system.assertion-source') AS source_eid,
      EXISTS (SELECT 1 FROM assertion_edge_subject) AS has_edge_subjects
  `)).rows[0]!;
  const now = new Date(snapshotRow.now).toISOString();
  const hasMerges = snapshotRow.has_merges;
  if (snapshotRow.evidence_eid === null) return null;
  const evidenceEid = snapshotRow.evidence_eid;
  const subjectEid = snapshotRow.subject_eid ?? '-1';
  const sourceEid = snapshotRow.source_eid ?? '-1';
  const hasEdgeSubjects = snapshotRow.has_edge_subjects;
  const selector = { validAt: now, recordedAt: now, contexts: [1] };
  const resolvedManifest = options.manifest ?? await readPublishedManifest(tx);
  const support = evidenceSupportRoles(resolvedManifest?.semanticBindings);
  const evidenceContract = withAssertionContract(contract);

  let targetUids: string[];
  if (options.targetFilter?.bucket === 'unavailable') {
    targetUids = [options.targetFilter.targetUid];
  } else if (options.targetFilter?.bucket === 'stale') {
    const tf = options.targetFilter;
    const isEdgeKind = contract.edge.some(e => e.name === tf.kind);
    const { rows } = isEdgeKind
      ? await tx.query<{ uid: string }>(`
        SELECT DISTINCT target.uid::text AS uid
        FROM edge relation
        JOIN entity k ON k.id = relation.entity_id AND k.sort = 'edge' AND k.name = $2
        JOIN assertion_edge_subject ae ON ae.edge_id = relation.id
        JOIN assertion a ON a.assertion_id = ae.assertion_id AND ${currentEvidenceAssertion}
        JOIN edge e ON e.from_node = a.assertion_id AND e.entity_id = (SELECT id FROM entity WHERE name = 'system.assertion-evidence')
        JOIN node target ON target.id = e.to_node
        WHERE relation.from_node = ($3::jsonb->>'from')::bigint
          AND relation.to_node = ($3::jsonb->>'to')::bigint
          AND relation.discriminator = coalesce($3::jsonb->>'discriminator', '')
      `, [now, tf.kind, JSON.stringify(tf.key)])
      : await tx.query<{ uid: string }>(`
        SELECT DISTINCT target.uid::text AS uid
        FROM node vertex
        JOIN entity k ON k.id = vertex.entity_id AND k.sort = 'node' AND k.name = $2
        JOIN edge subject ON subject.to_node = vertex.id AND subject.entity_id = (SELECT id FROM entity WHERE name = 'system.assertion-subject')
        JOIN assertion_vertex_subject av ON av.subject_edge_id = subject.id
        JOIN assertion a ON a.assertion_id = av.assertion_id AND ${currentEvidenceAssertion}
        JOIN edge e ON e.from_node = a.assertion_id AND e.entity_id = (SELECT id FROM entity WHERE name = 'system.assertion-evidence')
        JOIN node target ON target.id = e.to_node
        WHERE vertex.key = $3::jsonb
      `, [now, tf.kind, JSON.stringify(tf.key)]);
    targetUids = rows.map(row => row.uid);
  } else {
    const targets = await currentEvidenceTargets(tx, now, evidenceEid);
    targetUids = targets.map(target => target.uid);
  }
  if (targetUids.length === 0) return null;

  const profiles = await readEvidenceTargetProfiles(tx, evidenceContract, targetUids, selector, support);
  if (profiles.length === 0) return null;

  const supportKind = support?.kind;
  const profileRows = profiles.map(profile => ({
    target_id: profile.targetId,
    base_support: profile.baseSupport,
    target_unavailable: profile.targetUnavailable,
    target_invalid: profile.targetInvalid,
    target_is_support_kind: supportKind !== undefined && profile.targetKind === supportKind,
    has_path_dispatch: profile.hasPathDispatch,
    non_path_support: profile.nonPathSupport,
    active_paths: profile.activePaths,
    stale_paths: profile.stalePaths,
    unknown_paths: profile.unknownPaths,
    active_edge_ids: profile.activeEdgeIds,
    stale_edge_ids: profile.staleEdgeIds,
    content_len: profile.contentLen,
    line_count: profile.lineCount,
    target_digest: profile.targetDigest,
  }));
  const currentAvailableTargetIds = profiles
    .filter(profile => profile.isCurrentAvailable)
    .map(profile => profile.targetId);

  const declaredProps = declaredContractProps(contract);
  const parentSpecs = support !== undefined && 'edgeKind' in support
    ? collectParentSpecs(evidenceContract, resolvedManifest)
    : [];
  const dismissed = parseDismissedEvidence(options.dismissed, options.ruleId ?? 'evidence-applicability');

  const mayProduceFinding = profileRows.some(p =>
    p.target_unavailable
    || p.target_invalid
    || p.target_digest !== null
    || p.target_is_support_kind
    || p.base_support === 'stale'
    || (p.has_path_dispatch && (p.stale_paths.length > 0 || p.non_path_support === 'stale'))
    || p.stale_edge_ids.length > 0,
  );
  if (!mayProduceFinding) return null;

  const declaredPropKeys = declaredProps.map(dp => `${dp.sort}:${dp.kind}:${dp.property}`);
  const params: unknown[] = [
    now,
    JSON.stringify(profileRows),
    declaredPropKeys,
    JSON.stringify(dismissed.stale),
    JSON.stringify(dismissed.unavailable),
  ];
  const pushParam = (value: unknown): string => `$${params.push(value)}`;
  const pEvidenceEid = pushParam(evidenceEid);
  const pSubjectEid = pushParam(subjectEid);
  const pSourceEid = pushParam(sourceEid);

  const hasSupportEdge = support !== undefined && 'edgeKind' in support;
  let supersededCte = `superseded AS (SELECT NULL::bigint AS assertion_id, NULL::bigint AS stale_target, NULL::text AS stale_support_edge_id WHERE FALSE)`;
  if (hasSupportEdge) {
    const here = support.direction === 'from' ? 'from_node' : 'to_node';
    const there = support.direction === 'from' ? 'to_node' : 'from_node';
    const pSupportEdgeKind = pushParam(support.edgeKind);
    const pParentSpecs = pushParam(JSON.stringify(parentSpecs));
    const pCurrentTargets = pushParam(currentAvailableTargetIds);
    supersededCte = `
      parent_spec AS (
        SELECT e.id AS entity_id, x.parent_is_from
        FROM jsonb_to_recordset(${pParentSpecs}::jsonb) x(edge text, parent_is_from boolean)
        JOIN entity e ON e.name = x.edge AND e.sort = 'edge'
      ),
      multi_evidence AS MATERIALIZED (
        SELECT DISTINCT al.from_node AS assertion_id, al.to_node AS stale_target, al.support_edge_id AS stale_support_edge_id,
          other_e.to_node AS other_target, other_e.support_edge_id AS other_support_edge_id
        FROM active_links al
        JOIN edge other_e ON other_e.from_node = al.from_node
          AND other_e.entity_id = ${pEvidenceEid}::bigint
          AND (other_e.to_node <> al.to_node OR al.support_edge_id IS DISTINCT FROM other_e.support_edge_id::text)
        JOIN target_profiles other_tp ON other_tp.target_id = other_e.to_node
          AND NOT other_tp.target_unavailable AND NOT other_tp.target_invalid
          AND (
            (other_e.support_edge_id IS NOT NULL AND other_e.support_edge_id::text = ANY(other_tp.active_edge_ids))
            OR (other_e.support_edge_id IS NULL AND other_e.to_node = ANY(${pCurrentTargets}::bigint[]))
          )
        WHERE al.applicability = 'stale' AND NOT al.target_unavailable
          AND (al.discriminator NOT LIKE '{%' OR other_e.discriminator NOT LIKE '{%'
            OR (coalesce((al.discriminator::jsonb)->'index', '0'::jsonb) = coalesce((other_e.discriminator::jsonb)->'index', '0'::jsonb)
            AND coalesce(al.discriminator::jsonb->>'relation', 'supports') = coalesce(other_e.discriminator::jsonb->>'relation', 'supports')))
      ),
      sup_pairs AS (
        SELECT DISTINCT me.assertion_id, me.stale_target, me.stale_support_edge_id, old_sup.${there} AS old_source, new_sup.${there} AS new_source
        FROM multi_evidence me
        JOIN entity sup_k ON sup_k.name = ${pSupportEdgeKind} AND sup_k.sort = 'edge'
        JOIN edge old_sup ON old_sup.entity_id = sup_k.id AND old_sup.${here} = me.stale_target
          AND (me.stale_support_edge_id IS NULL OR old_sup.id = me.stale_support_edge_id::bigint)
        JOIN edge new_sup ON new_sup.entity_id = sup_k.id AND new_sup.${here} = me.other_target
          AND (me.other_support_edge_id IS NULL OR new_sup.id = me.other_support_edge_id)
      ),
      sup_ancestors(root_id, ancestor_id, depth, path) AS (
        SELECT DISTINCT new_source, new_source, 0, ARRAY[new_source] FROM sup_pairs
        UNION ALL
        SELECT anc.root_id,
          CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END,
          anc.depth + 1,
          anc.path || CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END
        FROM sup_ancestors anc
        JOIN parent_spec ps ON TRUE
        JOIN edge pe ON pe.entity_id = ps.entity_id
          AND ((ps.parent_is_from AND pe.to_node = anc.ancestor_id) OR (NOT ps.parent_is_from AND pe.from_node = anc.ancestor_id))
        WHERE anc.depth < 8
          AND NOT (CASE WHEN ps.parent_is_from THEN pe.from_node ELSE pe.to_node END = ANY(anc.path))
      ),
      superseded AS (
        SELECT DISTINCT p.assertion_id, p.stale_target, p.stale_support_edge_id
        FROM sup_pairs p
        JOIN sup_ancestors anc ON anc.root_id = p.new_source AND anc.ancestor_id = p.old_source
      )`;
  }

  let rawExtraWhere = '';
  let attachedExtraWhere = '';
  if (options.targetFilter?.bucket === 'unavailable') {
    const pOpinion = pushParam(options.targetFilter.opinion);
    rawExtraWhere = ` AND origin.uid = ${pOpinion}::uuid`;
  } else if (options.targetFilter?.bucket === 'stale') {
    const pKind = pushParam(options.targetFilter.kind);
    const pKey = pushParam(JSON.stringify(options.targetFilter.key));
    attachedExtraWhere = ` AND kind.name = ${pKind} AND (CASE WHEN vertex.id IS NOT NULL THEN vertex.key ELSE jsonb_build_object('from', relation.from_node, 'to', relation.to_node, 'discriminator', relation.discriminator) END) = ${pKey}::jsonb`;
  }

  const subjectIdExpr = hasMerges
    ? `CASE WHEN vertex.id IS NOT NULL THEN graph_assertion_target(vertex.id, r.from_node, 1, $1::timestamptz, $1::timestamptz) ELSE relation.id END`
    : `coalesce(vertex.id, relation.id)`;

  const edgeSubjectJoin = hasEdgeSubjects
    ? `LEFT JOIN LATERAL (
        SELECT rel.id, rel.entity_id, rel.from_node, rel.to_node, rel.discriminator
        FROM assertion_edge_subject ae
        JOIN edge rel ON rel.id = ae.edge_id
        WHERE vsub.vertex_id IS NULL AND ae.assertion_id = r.from_node
        LIMIT 1
      ) relation ON TRUE`
    : `LEFT JOIN (
        SELECT NULL::bigint AS id, NULL::bigint AS entity_id, NULL::bigint AS from_node, NULL::bigint AS to_node, NULL::text AS discriminator
        WHERE FALSE
      ) relation ON TRUE`;

  const candEdgeCtes = hasEdgeSubjects
    ? `cand_edge_subjects AS MATERIALIZED (
      SELECT DISTINCT raw_subject_id FROM attached_links WHERE sort = 'edge'
    ),
    cand_edge_slots AS MATERIALIZED (
      SELECT DISTINCT raw_subject_id, property FROM attached_links WHERE sort = 'edge'
      UNION
      SELECT raw_subject_id, '$exists'::text FROM cand_edge_subjects
    ),
    cand_edge_ranked AS (
      SELECT
        ces.raw_subject_id,
        a2.assertion_id,
        a2.property,
        a2.operation,
        lin2.source_id,
        row_number() OVER (
          PARTITION BY ces.raw_subject_id, a2.property, a2.language, lin2.source_id
          ORDER BY a2.recorded_sequence::bigint DESC
        ) AS rn
      FROM cand_edge_subjects ces
      JOIN assertion_edge_subject ae2 ON ae2.edge_id = ces.raw_subject_id
      JOIN LATERAL (
        SELECT a2.assertion_id, a2.property, a2.language, a2.operation, a2.recorded_sequence
        FROM assertion a2
        WHERE a2.assertion_id = ae2.assertion_id
          AND a2.context_id = 1
          AND a2.recorded_at <= $1::timestamptz AND a2.valid_from <= $1::timestamptz
          AND (a2.valid_to IS NULL OR a2.valid_to > $1::timestamptz)
        OFFSET 0
      ) a2 ON TRUE
      JOIN cand_edge_slots sl ON sl.raw_subject_id = ces.raw_subject_id AND sl.property = a2.property
      LEFT JOIN LATERAL (
        SELECT lin2.to_node AS source_id
        FROM edge lin2
        WHERE lin2.from_node = a2.assertion_id AND lin2.entity_id = ${pSourceEid}::bigint
      ) lin2 ON TRUE
    ),
    cand_edge_active AS (
      SELECT assertion_id
      FROM (
        SELECT assertion_id, rn, operation,
          bool_or(property = '$exists' AND rn = 1 AND operation = 'assert') OVER (PARTITION BY raw_subject_id, source_id) AS source_active
        FROM cand_edge_ranked
      ) t
      WHERE rn = 1 AND operation = 'assert' AND source_active
    ),`
    : `cand_edge_active AS (
      SELECT NULL::bigint AS assertion_id WHERE FALSE
    ),`;

  const candidateProfileCount = profileRows.filter(p =>
    p.target_unavailable
    || p.target_invalid
    || p.target_digest !== null
    || p.target_is_support_kind
    || p.base_support === 'stale'
    || (p.has_path_dispatch && (p.stale_paths.length > 0 || p.non_path_support === 'stale'))
    || p.stale_edge_ids.length > 0,
  ).length;
  const rawLinksFrom = options.targetFilter === undefined && candidateProfileCount > 50
    ? `(SELECT e.from_node, e.to_node, e.support_edge_id, e.discriminator, e.context_id FROM edge e WHERE e.entity_id = ${pEvidenceEid}::bigint OFFSET 0) e JOIN candidate_targets tp ON tp.target_id = e.to_node`
    : `candidate_targets tp JOIN edge e ON e.to_node = tp.target_id AND e.entity_id = ${pEvidenceEid}::bigint`;

  const cte = `
    WITH RECURSIVE
    target_profiles AS MATERIALIZED (
      SELECT
        (x.target_id)::bigint AS target_id,
        x.base_support,
        x.target_unavailable,
        x.target_invalid,
        x.target_is_support_kind,
        x.has_path_dispatch,
        x.non_path_support,
        x.active_paths,
        x.stale_paths,
        x.unknown_paths,
        x.active_edge_ids,
        x.stale_edge_ids,
        x.content_len,
        x.line_count,
        x.target_digest
      FROM jsonb_to_recordset($2::jsonb) AS x(
        target_id text,
        base_support text,
        target_unavailable boolean,
        target_invalid boolean,
        target_is_support_kind boolean,
        has_path_dispatch boolean,
        non_path_support text,
        active_paths text[],
        stale_paths text[],
        unknown_paths text[],
        active_edge_ids text[],
        stale_edge_ids text[],
        content_len int,
        line_count int,
        target_digest text
      )
    ),
    candidate_targets AS MATERIALIZED (
      SELECT
        tp.*,
        t.uid::text AS target_uid,
        tk.name AS target_kind,
        t.key AS target_key
      FROM target_profiles tp
      JOIN LATERAL (SELECT t.id, t.uid, t.entity_id, t.key FROM node t WHERE t.id = tp.target_id OFFSET 0) t ON TRUE
      JOIN entity tk ON tk.id = t.entity_id
      WHERE tp.target_unavailable
        OR tp.target_invalid
        OR tp.target_digest IS NOT NULL
        OR tp.target_is_support_kind
        OR tp.base_support = 'stale'
        OR (tp.has_path_dispatch AND (cardinality(tp.stale_paths) > 0 OR tp.non_path_support = 'stale'))
        OR cardinality(tp.stale_edge_ids) > 0
    ),
    classified_edges AS MATERIALIZED (
      SELECT
        p.from_node,
        p.to_node,
        p.support_edge_id,
        p.discriminator,
        p.context_id,
        p.target_unavailable,
        p.target_uid,
        p.target_kind,
        p.target_key,
        cls.applicability
      FROM (
        SELECT
          e.from_node,
          e.to_node,
          e.support_edge_id::text AS support_edge_id,
          e.discriminator,
          e.context_id,
          tp.target_unavailable,
          tp.target_invalid,
          tp.target_is_support_kind,
          tp.has_path_dispatch,
          tp.non_path_support,
          tp.base_support,
          tp.active_paths,
          tp.stale_paths,
          tp.unknown_paths,
          tp.active_edge_ids,
          tp.stale_edge_ids,
          tp.content_len,
          tp.line_count,
          tp.target_digest,
          tp.target_uid,
          tp.target_kind,
          tp.target_key,
          CASE
            WHEN tp.target_unavailable OR tp.target_invalid THEN NULL::jsonb
            WHEN (tp.target_digest IS NULL AND NOT tp.has_path_dispatch) THEN NULL::jsonb
            WHEN e.discriminator LIKE '{%' THEN (e.discriminator::jsonb)->'locator'
            ELSE NULL::jsonb
          END AS loc
        FROM ${rawLinksFrom}
        OFFSET 0
      ) p
      CROSS JOIN LATERAL (
        SELECT
          CASE
            WHEN p.support_edge_id IS NOT NULL THEN
              CASE
                WHEN p.support_edge_id = ANY(p.active_edge_ids) THEN 'current'
                WHEN p.support_edge_id = ANY(p.stale_edge_ids) THEN 'stale'
                ELSE 'unknown'
              END
            WHEN p.has_path_dispatch AND p.loc IS NOT NULL AND jsonb_typeof(p.loc->'path') = 'string' THEN
              CASE
                WHEN (p.loc->>'path') = ANY(p.active_paths) THEN 'current'
                WHEN (p.loc->>'path') = ANY(p.stale_paths) THEN 'stale'
                WHEN (p.loc->>'path') = ANY(p.unknown_paths) THEN 'unknown'
                ELSE p.non_path_support
              END
            ELSE p.base_support
          END AS support_app,
          (p.target_invalid OR (
            p.target_digest IS NOT NULL AND p.loc IS NOT NULL AND (
              (p.loc->>'digest' IS NOT NULL AND p.loc->>'digest' <> p.target_digest)
              OR (jsonb_typeof(p.loc->'end') = 'number' AND (p.loc->>'end')::numeric > p.content_len)
              OR (jsonb_typeof(p.loc->'lineEnd') = 'number' AND (p.loc->>'lineEnd')::numeric > p.line_count)
            )
          )) AS loc_invalid
      ) eval
      CROSS JOIN LATERAL (
        SELECT CASE
          WHEN eval.loc_invalid THEN 'unavailable'
          WHEN eval.support_app = 'stale' THEN 'stale'
          WHEN p.target_unavailable OR (p.target_is_support_kind AND eval.support_app = 'unknown') THEN 'unavailable'
          ELSE NULL
        END AS applicability
      ) cls
      WHERE cls.applicability IS NOT NULL
    ),
    raw_links AS MATERIALIZED (
      SELECT
        ce.from_node,
        ce.to_node,
        ce.support_edge_id,
        ce.discriminator,
        ce.context_id,
        origin.uid::text AS assertion_uid,
        a.property,
        a.language,
        a.operation,
        a.valid_to,
        a.recorded_sequence,
        ce.target_unavailable,
        ce.target_uid,
        ce.target_kind,
        ce.target_key,
        ce.applicability
      FROM classified_edges ce
      JOIN node origin ON origin.id = ce.from_node
      JOIN assertion a ON a.assertion_id = ce.from_node
        AND a.context_id = 1
        AND ${currentEvidenceAssertion}
      WHERE TRUE${rawExtraWhere}
    ),
    attached_links AS MATERIALIZED (
      SELECT
        r.from_node,
        r.to_node,
        r.support_edge_id,
        r.discriminator,
        r.context_id,
        r.assertion_uid,
        r.property,
        r.language,
        r.operation,
        r.valid_to,
        r.recorded_sequence,
        r.target_unavailable,
        r.applicability,
        CASE WHEN vertex.id IS NULL THEN 'edge' ELSE 'vertex' END AS sort,
        kind.name AS kind,
        coalesce(vertex.id, relation.id) AS raw_subject_id,
        ${subjectIdExpr} AS subject_id,
        CASE WHEN vertex.id IS NOT NULL THEN vertex.key
          ELSE jsonb_build_object('from', relation.from_node, 'to', relation.to_node, 'discriminator', relation.discriminator)
        END AS subject_key,
        r.target_uid,
        r.target_kind,
        r.target_key,
        src.source_id,
        src.producer
      FROM raw_links r
      LEFT JOIN LATERAL (
        SELECT subject.to_node AS vertex_id
        FROM edge subject
        WHERE subject.from_node = r.from_node AND subject.entity_id = ${pSubjectEid}::bigint
        LIMIT 1
      ) vsub ON TRUE
      LEFT JOIN node vertex ON vertex.id = vsub.vertex_id
      ${edgeSubjectJoin}
      JOIN entity kind ON kind.id = coalesce(vertex.entity_id, relation.entity_id)
      LEFT JOIN LATERAL (
        SELECT lin.to_node AS source_id, sn.uid::text AS producer
        FROM edge lin JOIN node sn ON sn.id = lin.to_node
        WHERE lin.from_node = r.from_node AND lin.entity_id = ${pSourceEid}::bigint
        LIMIT 1
      ) src ON TRUE
      WHERE ((CASE WHEN vertex.id IS NULL THEN 'edge' ELSE 'vertex' END) || ':' || kind.name || ':' || r.property) = ANY($3::text[])${attachedExtraWhere}
    ),
    cand_vertex_subjects AS MATERIALIZED (
      SELECT DISTINCT raw_subject_id FROM attached_links WHERE sort = 'vertex'
    ),
    cand_vertex_slots AS MATERIALIZED (
      SELECT DISTINCT raw_subject_id, property FROM attached_links WHERE sort = 'vertex'
      UNION
      SELECT raw_subject_id, '$exists'::text FROM cand_vertex_subjects
    ),
    cand_vertex_ranked AS (
      SELECT
        cvs.raw_subject_id,
        a2.assertion_id,
        a2.property,
        a2.operation,
        lin2.source_id,
        row_number() OVER (
          PARTITION BY cvs.raw_subject_id, a2.property, a2.language, lin2.source_id
          ORDER BY a2.recorded_sequence::bigint DESC
        ) AS rn
      FROM cand_vertex_subjects cvs
      JOIN edge subj2 ON subj2.to_node = cvs.raw_subject_id AND subj2.entity_id = ${pSubjectEid}::bigint
      JOIN assertion_vertex_subject av2 ON av2.subject_edge_id = subj2.id
      JOIN assertion a2 ON a2.assertion_id = av2.assertion_id
        AND a2.context_id = 1
        AND a2.recorded_at <= $1::timestamptz AND a2.valid_from <= $1::timestamptz
        AND (a2.valid_to IS NULL OR a2.valid_to > $1::timestamptz)
      JOIN cand_vertex_slots sl ON sl.raw_subject_id = cvs.raw_subject_id AND sl.property = a2.property
      LEFT JOIN LATERAL (
        SELECT lin2.to_node AS source_id
        FROM edge lin2
        WHERE lin2.from_node = a2.assertion_id AND lin2.entity_id = ${pSourceEid}::bigint
      ) lin2 ON TRUE
    ),
    cand_vertex_active AS (
      SELECT assertion_id
      FROM (
        SELECT assertion_id, rn, operation,
          bool_or(property = '$exists' AND rn = 1 AND operation = 'assert') OVER (PARTITION BY raw_subject_id, source_id) AS source_active
        FROM cand_vertex_ranked
      ) t
      WHERE rn = 1 AND operation = 'assert' AND source_active
    ),
    ${candEdgeCtes}
    active_assertions AS MATERIALIZED (
      SELECT assertion_id FROM cand_vertex_active
      UNION ALL
      SELECT assertion_id FROM cand_edge_active
    ),
    active_links AS MATERIALIZED (
      SELECT al.*
      FROM attached_links al
      WHERE EXISTS (SELECT 1 FROM active_assertions aa WHERE aa.assertion_id = al.from_node)
    ),
    ${supersededCte},
    effective_findings AS (
      SELECT al.*
      FROM active_links al
      WHERE NOT (
        al.applicability = 'stale'
        AND EXISTS (SELECT 1 FROM superseded s WHERE s.assertion_id = al.from_node AND s.stale_target = al.to_node AND s.stale_support_edge_id IS NOT DISTINCT FROM al.support_edge_id)
      )
    ),
    dismissed_stale AS (
      SELECT x.kind, x.key FROM jsonb_to_recordset($4::jsonb) AS x(kind text, key jsonb)
    ),
    dismissed_unavailable AS (
      SELECT x.kind, x.key, x.opinion, x.target_uid, x.locator, x.relation
      FROM jsonb_to_recordset($5::jsonb) AS x(kind text, key jsonb, opinion text, target_uid text, locator jsonb, relation text)
    ),
    unavailable_rows AS (
      SELECT
        'unavailable'::text AS kind_bucket,
        ef.sort, ef.kind, ef.subject_id, ef.subject_key,
        ef.from_node, ef.to_node, ef.support_edge_id, ef.discriminator, ef.context_id,
        ef.assertion_uid, ef.producer, ef.operation, ef.valid_to,
        ef.target_uid, ef.target_kind, ef.target_key,
        1::int AS stale_count,
        EXISTS (
          SELECT 1 FROM dismissed_unavailable d
          WHERE d.kind = ef.kind
            AND d.key = ef.subject_key
            AND d.opinion = ef.assertion_uid
            AND d.target_uid = ef.target_uid
            AND d.locator = CASE WHEN ef.discriminator LIKE '{%' THEN coalesce((ef.discriminator::jsonb)->'locator', '{}'::jsonb) ELSE '{}'::jsonb END
            AND d.relation = CASE WHEN ef.discriminator LIKE '{%' THEN coalesce(ef.discriminator::jsonb->>'relation', 'supports') ELSE 'supports' END
        ) AS is_dismissed
      FROM effective_findings ef
      WHERE ef.applicability = 'unavailable'
    ),
    stale_counted AS (
      SELECT
        ef.*,
        COUNT(*) OVER (PARTITION BY ef.sort, ef.kind, ef.subject_id)::int AS stale_count,
        row_number() OVER (PARTITION BY ef.sort, ef.kind, ef.subject_id ORDER BY ef.from_node, ef.to_node, ef.discriminator COLLATE "C", ef.context_id) AS rn
      FROM effective_findings ef
      WHERE ef.applicability = 'stale'
    ),
    stale_rows AS (
      SELECT
        'stale'::text AS kind_bucket,
        sc.sort, sc.kind, sc.subject_id, sc.subject_key,
        sc.from_node, sc.to_node, sc.support_edge_id, sc.discriminator, sc.context_id,
        sc.assertion_uid, sc.producer, sc.operation, sc.valid_to,
        sc.target_uid, sc.target_kind, sc.target_key,
        sc.stale_count,
        EXISTS (
          SELECT 1 FROM dismissed_stale d
          WHERE d.kind = sc.kind AND d.key = sc.subject_key
        ) AS is_dismissed
      FROM stale_counted sc
      WHERE sc.rn = 1
    ),
    grouped AS (
      SELECT * FROM unavailable_rows
      UNION ALL
      SELECT * FROM stale_rows
    )`;

  return { now, selector, evidenceContract, support, cte, params };
  });
}

function entryFromSqlRow(
  row: EvidenceSqlRow,
  state: import('./evidence-read.js').EvidenceState,
  supportKind: string | undefined,
  source?: import('./contract.js').EntityRefDraft,
): EvidenceFindingEntry {
  const parsed = row.discriminator.startsWith('{')
    ? JSON.parse(row.discriminator) as { locator?: Record<string, unknown>; relation?: string }
    : {};
  const locator = parsed.locator ?? {};
  const relation = parsed.relation ?? 'supports';
  const evidence = {
    target: { kind: row.target_kind, uid: row.target_uid, key: row.target_key },
    ...(source === undefined ? {} : { source }),
    locator,
    relation,
  };
  const effectiveBucket = evidenceApplicability(state, row.target_kind, supportKind) ?? row.kind_bucket ?? 'unavailable';
  const finding: StaleEvidence = {
    kind: row.kind,
    key: row.subject_key,
    opinion: row.assertion_uid,
    producer: row.producer ?? '',
    evidence,
    reason: effectiveBucket === 'stale'
      ? 'the immutable evidence no longer supports the current source'
      : state.issues.join('; ') || 'current evidence support is unavailable',
    applicability: effectiveBucket,
    state,
  };
  if (effectiveBucket === 'stale') {
    return { kind: 'stale', identity: `${row.kind}:${JSON.stringify(row.subject_key)}:stale`, count: row.stale_count, finding };
  }
  const identity = `${row.kind}:${JSON.stringify(row.subject_key)}:opinion:${row.assertion_uid}:${JSON.stringify(evidence)}`;
  return { kind: 'unavailable', identity, finding };
}

/** Exact SQL aggregation of evidence-applicability counts (unavailable, stale, dismissed) without transferring rows to JS. */
export async function summarizeEvidenceFindings(
  owner: DatabaseOwner,
  contract: GraphContract,
  options: {
    readonly manifest?: Pick<KindsManifest, 'semanticBindings'>;
    readonly dismissed?: ReadonlySet<string>;
    readonly ruleId?: string;
  } = {},
): Promise<EvidenceProblemsSummary> {
  return await withSpan('graph.vanishedCurrentEvidence', {}, async () => await owner.transaction('snapshot', async tx => {
    const setup = await prepareEvidenceFindingsSql(tx, contract, options);
    if (setup === null) return { unavailable: 0, stale: 0, dismissed: 0 };
    const { rows } = await tx.query<{ unavailable: number; stale: number; dismissed: number }>(`
      ${setup.cte}
      SELECT
        COUNT(*) FILTER (WHERE kind_bucket = 'unavailable' AND NOT is_dismissed)::int AS unavailable,
        COUNT(*) FILTER (WHERE kind_bucket = 'stale' AND NOT is_dismissed)::int AS stale,
        COUNT(*) FILTER (WHERE is_dismissed)::int AS dismissed
      FROM grouped
    `, setup.params);
    return rows[0] ?? { unavailable: 0, stale: 0, dismissed: 0 };
  }));
}

/** Deterministic SQL-paged read of evidence-applicability rows: unavailable first, then stale, full proof only on the returned slice. */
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
  return await withSpan('graph.vanishedCurrentEvidence.page', {}, async () => await owner.transaction('snapshot', async tx => {
    const setup = await prepareEvidenceFindingsSql(tx, contract, options);
    if (setup === null) {
      return { total: 0, offset: options.offset, limit: options.limit, hasMore: false, items: [] };
    }
    const { readEvidenceStates } = await import('./evidence-read.js');
    const params = [...setup.params];
    const pKind = `$${params.push(options.kind ?? null)}`;
    const pLimit = `$${params.push(options.limit)}`;
    const pOffset = `$${params.push(options.offset)}`;
    const { rows } = await tx.query<EvidenceSqlRow & { readonly total_count: number }>(`
      ${setup.cte},
      filtered AS MATERIALIZED (
        SELECT * FROM grouped
        WHERE NOT is_dismissed
          AND (${pKind}::text IS NULL OR kind_bucket = ${pKind}::text)
      ),
      totals AS (SELECT COUNT(*)::int AS total_count FROM filtered),
      slice AS (
        SELECT * FROM filtered
        ORDER BY
          CASE WHEN kind_bucket = 'unavailable' THEN 0 ELSE 1 END,
          kind COLLATE "C",
          subject_key::text COLLATE "C",
          assertion_uid COLLATE "C",
          to_node,
          discriminator COLLATE "C"
        LIMIT ${pLimit}::int OFFSET ${pOffset}::int
      )
      SELECT totals.total_count, slice.kind_bucket, slice.sort, slice.kind, slice.subject_key,
        slice.assertion_uid, slice.producer, slice.operation, slice.valid_to,
        slice.to_node, slice.support_edge_id,
        slice.target_uid, slice.target_kind, slice.target_key, slice.discriminator, slice.stale_count
      FROM totals LEFT JOIN slice ON TRUE
    `, params);
    const total = rows[0]?.total_count ?? 0;
    const slice = rows.filter((row): row is EvidenceSqlRow & { readonly total_count: number; readonly kind_bucket: 'unavailable' | 'stale' } => row.kind_bucket !== null);
    if (slice.length === 0) {
      return { total, offset: options.offset, limit: options.limit, hasMore: false, items: [] };
    }
    const states = await readEvidenceStates(tx, setup.evidenceContract, slice.map(row => {
      const parsed = row.discriminator.startsWith('{')
        ? JSON.parse(row.discriminator) as { locator?: Record<string, unknown> }
        : {};
      return {
        targetUid: row.target_uid,
        locator: parsed.locator ?? {},
        assertion: {
          operation: row.operation,
          validTo: row.valid_to === null ? null : new Date(row.valid_to).toISOString(),
        },
        supportEdgeId: row.support_edge_id,
      };
    }), setup.selector, setup.support);
    const boundSupportPairs = [...new Map(slice.flatMap(row =>
      row.support_edge_id === null ? [] : [[row.support_edge_id, { id: row.support_edge_id, targetId: Number(row.to_node) }]])).values()];
    const sourcesByEdgeId = await resolveBoundSupportSources(tx, contract, setup.support, boundSupportPairs);
    const items = slice.map((row, index) => entryFromSqlRow(row, states[index]!, setup.support?.kind, row.support_edge_id === null ? undefined : sourcesByEdgeId.get(row.support_edge_id)));
    return { total, offset: options.offset, limit: options.limit, hasMore: options.offset + slice.length < total, items };
  }));
}

/** Targeted O(1) SQL lookup of a single evidence-applicability finding by its identity (for cold-cache dismiss / create-task). */
export async function findEvidenceFindingByIdentity(
  owner: DatabaseOwner,
  contract: GraphContract,
  options: {
    readonly manifest?: Pick<KindsManifest, 'semanticBindings'>;
    readonly identity: string;
  },
): Promise<EvidenceFindingEntry | undefined> {
  const parsed = parseEvidenceIdentity(options.identity);
  if (parsed === undefined) return undefined;
  return await withSpan('graph.vanishedCurrentEvidence.find', {}, async () => await owner.transaction('snapshot', async tx => {
    const setup = await prepareEvidenceFindingsSql(tx, contract, { manifest: options.manifest, targetFilter: parsed });
    if (setup === null) return undefined;
    const { readEvidenceStates } = await import('./evidence-read.js');
    const params = [...setup.params];
    const pBucket = `$${params.push(parsed.bucket)}`;
    const { rows } = await tx.query<EvidenceSqlRow>(`
      ${setup.cte}
      SELECT kind_bucket, sort, kind, subject_key, assertion_uid, producer, operation, valid_to,
        to_node, support_edge_id,
        target_uid, target_kind, target_key, discriminator, stale_count
      FROM grouped
      WHERE kind_bucket = ${pBucket}::text
      ORDER BY from_node, to_node, discriminator COLLATE "C", context_id
      LIMIT 10
    `, params);
    if (rows.length === 0) return undefined;
    const states = await readEvidenceStates(tx, setup.evidenceContract, rows.map(row => {
      const disc = row.discriminator.startsWith('{')
        ? JSON.parse(row.discriminator) as { locator?: Record<string, unknown> }
        : {};
      return {
        targetUid: row.target_uid,
        locator: disc.locator ?? {},
        assertion: {
          operation: row.operation,
          validTo: row.valid_to === null ? null : new Date(row.valid_to).toISOString(),
        },
        supportEdgeId: row.support_edge_id,
      };
    }), setup.selector, setup.support);
    const boundSupportPairs = [...new Map(rows.flatMap(row =>
      row.support_edge_id === null ? [] : [[row.support_edge_id, { id: row.support_edge_id, targetId: Number(row.to_node) }]])).values()];
    const sourcesByEdgeId = await resolveBoundSupportSources(tx, contract, setup.support, boundSupportPairs);
    for (const [index, row] of rows.entries()) {
      const entry = entryFromSqlRow(row, states[index]!, setup.support?.kind, row.support_edge_id === null ? undefined : sourcesByEdgeId.get(row.support_edge_id));
      if (entry.identity === options.identity) return entry;
    }
    return undefined;
  }));
}
