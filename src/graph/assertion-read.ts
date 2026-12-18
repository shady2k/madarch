/** Typed assertion reads shared by every graph view (decision 0039, item 25). */
import type { SqlExecutor } from '../sql-driver.js';
import { withSpan } from '../obs/trace.js';
import { assertionValueTableName } from './contract.js';
import { vertexKindPresentSql } from './system-contract.js';
import { mergeAllocationAssertionsSql, mergePeersSql } from './merge-candidates.js';
export interface AssertionRow {
  readonly id: string;
  readonly subject: { readonly type: 'vertex'; readonly uid: string } | { readonly type: 'edge'; readonly id: string; readonly kind: string; readonly from: string; readonly to: string };
  readonly property: string;
  readonly context: number;
  readonly language: string | null;
  readonly source: string;
  readonly value: unknown;
  readonly operation: 'assert' | 'retract';
  readonly validFrom: string;
  readonly validTo: string | null;
  readonly recordedAt: string;
  readonly recordedSequence: bigint;
}

export interface AssertionSqlSelector {
  readonly diagnostics?: boolean;
  /** Include the first evidence link by discriminator and edge UID, with its target identity. */
  readonly firstEvidenceLink?: boolean;
  /**
   * Read only the rows a current-value answer is made of: the selected row of each stream and the rows that
   * still stand (`active`). Left out, every history row is returned with its flags, which is what a reader of
   * opinions, evidence and disputes needs (0039 item 25).
   */
  readonly currentValues?: boolean;
  /** Emit only the authoritative value in each language when a caller needs no other stream or its flags. */
  readonly selectedOnly?: boolean;
  /** A value or activity read can omit the assertions' evidence attachments. */
  readonly includeEvidence?: boolean;
  /** Only join the $exists typed value table; skip heavy non-$exists value tables when only assertion activity is read. */
  readonly existenceValuesOnly?: boolean;
  /** The narrowed rows carry the unit filter themselves, so the selection reads one flag instead of a subplan. */
  readonly rawUnitFlag?: boolean;
  readonly unitUids?: readonly string[];
  readonly sourceUids?: readonly string[];
  readonly currentStatement?: boolean;
  /** Fill control records take effect when visible to PostgreSQL. Explicit as-of times still apply both bounds. */
  readonly currentFillState?: boolean;
  /** Immediate installation records use transaction visibility under the graph write lock. */
  readonly currentInstallation?: boolean;
  readonly validAt?: string;
  readonly recordedAt?: string;
  readonly contexts?: readonly number[];
  readonly contextRecordedThrough?: Readonly<Record<number, string | null>>;
  readonly projectMergedSubjects?: boolean;
  readonly resolvedAssertionIds?: readonly string[];
}

/** Item 25: pin the base, choose the nearest source layer, then recorded and valid-time order. */
export function assertionSelectionSql(raw: string, selector: AssertionSqlSelector = {}, parameter?: (value: unknown) => string): string {
  const quote = (value: string): string => "'" + value.replaceAll("'", "''") + "'";
  for (const at of [selector.validAt, selector.recordedAt]) if (at !== undefined && !Number.isFinite(Date.parse(at))) throw new Error(`${import.meta.path}:37: invalid temporal selector ${JSON.stringify(at)}`);
  const contexts = selector.contexts ?? [1];
  if (contexts.length === 0 || contexts.some(id => !Number.isSafeInteger(id))) throw new Error(`${import.meta.path}:39: invalid context selector`);
  const bind = parameter ?? ((value: unknown) => typeof value === 'number' ? String(value) : quote(String(value)));
  const array = (values: readonly unknown[], type: string): string => parameter ? `${parameter(values)}::${type}[]` : `ARRAY[${values.map(value => quote(String(value))).join(',')}]::${type}[]`;
  const currentTime = selector.currentStatement === true ? 'statement_timestamp()' : 'transaction_timestamp()';
  const valid = selector.validAt === undefined ? currentTime : `${bind(selector.validAt)}::timestamptz`;
  const recorded = selector.recordedAt === undefined ? currentTime : `${bind(selector.recordedAt)}::timestamptz`;
  const noAsOf = selector.validAt === undefined && selector.recordedAt === undefined;
  const currentInstallation = selector.currentInstallation === true && noAsOf;
  const currentState = currentInstallation || (selector.currentFillState === true && noAsOf);
  const recordedVisible = currentState ? 'TRUE' : `r.recorded_at<=${recorded}`;
  const validStarted = currentState ? 'TRUE' : `(raw_row).valid_from<=${valid}`;
  // An installation must still be valid at the normal start of a new startup operation.
  const expiry = currentInstallation ? `greatest(${valid},transaction_timestamp())` : valid;
  const validNotEnded = `((raw_row).valid_to IS NULL OR (raw_row).valid_to>${expiry})`;
  const cutoffs = Object.entries(selector.contextRecordedThrough ?? {}).filter(([,seq]) => seq !== null).map(([id,seq]) => {
    if (!Number.isSafeInteger(Number(id)) || BigInt(seq!) < 0n) throw new Error(`${import.meta.path}:44: invalid context recorded cutoff`);
    return { context: Number(id), sequence: BigInt(seq!).toString() };
  });
  const fences = parameter
    ? `NOT EXISTS(SELECT 1 FROM jsonb_to_recordset(${parameter(JSON.stringify(cutoffs))}::jsonb) fence(context bigint,sequence bigint) WHERE fence.context=r.context_id AND r.recorded_sequence::bigint>fence.sequence)`
    : cutoffs.map(fence => `(r.context_id<>${fence.context} OR r.recorded_sequence::bigint<=${fence.sequence})`).join(' AND ') || 'TRUE';
  // A current-value answer is made of the rows that are candidates for a stream: a row outside its stream's instant is
  // never picked and never output, so the picks read only the candidates and the history's sort stays out of their way.
  // The flags a history read states (diagnostics) keep every row, so this narrowing applies to current values alone.
  const narrowedRows = selector.currentValues === true && selector.diagnostics !== true;
  const selectedOnly = selector.selectedOnly === true && narrowedRows;
  // Keep raw columns in a composite so window bookkeeping never changes the public row.
  // Candidate flags partition each rank; key-wide flags preserve identity semantics for repeated raw rows.
  return `WITH RECURSIVE context_path AS (
    SELECT id,parent,parent_recorded_seq,0 AS layer,NULL::bigint AS cutoff FROM context WHERE id=${bind(contexts[0])}
    UNION ALL SELECT c.id,c.parent,c.parent_recorded_seq,p.layer+1,least(p.cutoff,p.parent_recorded_seq)
    FROM context c JOIN context_path p ON c.id=p.parent
  ), raw AS MATERIALIZED (${raw}), eligible AS (
    SELECT r AS raw_row,${selector.projectMergedSubjects ? 'r.original_subject_id' : 'r.subject_id'} AS stream_subject_id,p.layer,
      coalesce(p.id IS NOT NULL AND ${selector.unitUids === undefined ? 'TRUE' : selector.rawUnitFlag === true ? 'r.unit_ok' : `EXISTS(SELECT 1 FROM edge unit_edge JOIN entity unit_kind ON unit_kind.id=unit_edge.entity_id JOIN node unit_node ON unit_node.id=unit_edge.to_node WHERE unit_edge.from_node=r.assertion_id AND unit_kind.name='system.assertion-unit' AND unit_node.uid=ANY(${array(selector.unitUids,'uuid')}))`} AND ${selector.sourceUids === undefined ? 'TRUE' : `r.source=ANY(${array(selector.sourceUids,'text')})`} AND ${recordedVisible} AND (p.cutoff IS NULL OR r.recorded_sequence::bigint<=p.cutoff) AND ${fences},false) AS eligible
    FROM raw r LEFT JOIN context_path p ON p.id=r.context_id
  ), layers AS (
    SELECT eligible.*,min(layer) FILTER (WHERE eligible) OVER (
      PARTITION BY (raw_row).request_index,(raw_row).subject_id,stream_subject_id,(raw_row).property,(raw_row).language,(raw_row).source) AS nearest
    FROM eligible
  ), candidates AS (
    SELECT layers.*,coalesce(eligible AND layer=nearest AND ${validStarted}
      AND ${validNotEnded},false) AS stream_candidate FROM layers
  )${narrowedRows ? `, picked AS MATERIALIZED (
    SELECT * FROM candidates WHERE stream_candidate)` : ''}, streams AS (
    SELECT ${narrowedRows ? 'picked' : 'candidates'}.*,stream_candidate AND row_number() OVER (
      PARTITION BY (raw_row).request_index,(raw_row).subject_id,stream_subject_id,(raw_row).property,(raw_row).language,(raw_row).source,stream_candidate
      ORDER BY (raw_row).recorded_sequence::bigint DESC,(raw_row).id COLLATE "C" DESC)=1 AS stream_pick
    FROM ${narrowedRows ? 'picked' : 'candidates'}
  ), active AS (
    SELECT streams.*,stream_pick AND (raw_row).operation='assert' AS active_pick FROM streams
  ), selected AS (
    SELECT active.*,active_pick AND row_number() OVER (
      PARTITION BY (raw_row).request_index,(raw_row).subject_id,(raw_row).property,(raw_row).language,active_pick
      ORDER BY ((raw_row).id=ANY(${array(selector.resolvedAssertionIds ?? [],'text')})) DESC,
        ${currentState ? '' : '(raw_row).valid_from DESC,'}(raw_row).recorded_sequence::bigint DESC,(raw_row).id COLLATE "C" DESC)=1 AS selection_pick
    FROM active
  )${selectedOnly ? `SELECT (raw_row).*,true AS active,true AS selected FROM selected WHERE selection_pick` : `, flags AS (
    SELECT selected.*,
      bool_or(active_pick) OVER identity AS active_flag,
      bool_or(selection_pick) OVER identity AS selected_flag,
      bool_or(eligible) OVER identity AS eligible_flag,
      bool_or(stream_pick) OVER identity AS stream_flag
    FROM selected WINDOW identity AS (PARTITION BY (raw_row).request_index,(raw_row).id)
  ) SELECT (raw_row).*,active_flag AS active,selected_flag AS selected${selector.diagnostics ? `,
      layer IS NOT NULL AS diagnostic_context,
      ${currentState ? 'TRUE' : `(raw_row).recorded_at<=${recorded}`} AS diagnostic_recorded,
      ${validStarted} AND ${validNotEnded} AS diagnostic_valid,
      NOT (${validStarted}) AS diagnostic_valid_before,
      NOT ${validNotEnded} AS diagnostic_valid_after,
      eligible_flag AS diagnostic_eligible,
      stream_flag AS diagnostic_stream` : ''}
    FROM flags`}`;
}

/** Current existence of known fill control subjects, reached through their assertion attachments. */
export function activeFillSubjectsSql(sort: 'vertex' | 'edge', kind: string, subjects: string, context: number): string {
  const attachments = sort === 'vertex'
    ? `SELECT a.assertion_id FROM edge link JOIN assertion_vertex_subject a ON a.subject_edge_id=link.id
       WHERE link.to_node=subject.id AND link.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')`
    : `SELECT a.assertion_id FROM assertion_edge_subject a WHERE a.edge_id=subject.id`;
  const selected = assertionSelectionSql(`
    SELECT 0 AS request_index,subject.id AS subject_id,statement.uid::text AS id,
      a.property,a.context_id,a.language,a.operation,a.valid_from,a.valid_to,a.recorded_at,a.recorded_sequence,v.value,
      (SELECT lineage.to_node::text FROM edge lineage
       WHERE lineage.from_node=a.assertion_id AND lineage.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')) AS source
    FROM (${subjects}) subject
    CROSS JOIN LATERAL (${attachments} OFFSET 0) attached
    JOIN assertion a ON a.assertion_id=attached.assertion_id
    JOIN node statement ON statement.id=a.assertion_id
    LEFT JOIN "${assertionValueTableName(kind, sort, '$exists')}" v ON v.assertion_id=a.assertion_id
    WHERE a.property='$exists'`, { currentFillState: true, currentStatement: true, currentValues: true, contexts: [context] });
  return `SELECT subject_id AS id FROM (${selected}) existence WHERE selected AND value=TRUE`;
}

/** Current typed vertex values for SQL readers that aggregate in the database. */
export function selectedVertexValuesSql(
  kind: string, properties: readonly string[], subjects: string | { readonly ids: string },
  parameter: (value: unknown) => string,
  read: boolean | Pick<AssertionSqlSelector, 'currentStatement' | 'currentFillState'> = false,
): string {
  const fields = parameter(properties);
  const selector = typeof read === 'boolean' ? { currentStatement: read } : read;
  const byId = typeof subjects === 'string' ? undefined : subjects.ids;
  const fill = byId !== undefined || selector.currentFillState === true;
  const source = (alias: string) => `(SELECT lineage.to_node FROM edge lineage
    WHERE lineage.from_node=${alias}.assertion_id AND lineage.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source'))`;
  const attachments = fill
    ? `CROSS JOIN LATERAL (
      SELECT header.* FROM edge link
      JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=link.id
      JOIN assertion header ON header.assertion_id=attachment.assertion_id
      WHERE link.to_node=subject.id AND link.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
        AND header.property=ANY(${fields}::text[])
      OFFSET 0
    ) a`
    : `JOIN edge link ON link.to_node=subject.id AND link.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
    JOIN assertion_vertex_subject attachment ON attachment.subject_edge_id=link.id
    JOIN assertion a ON a.assertion_id=attachment.assertion_id AND a.property=ANY(${fields}::text[])`;
  const instant = selector.currentStatement ? 'statement_timestamp()' : 'transaction_timestamp()';
  const raw = byId === undefined ? `
    SELECT 0 AS request_index, subject.id AS subject_id, a.assertion_id,
      a.property, a.context_id, a.language, a.operation, a.valid_from, a.valid_to, a.recorded_at, a.recorded_sequence
      ${fill ? '' : `, ${source('a')} AS source`}
    FROM (${subjects}) subject
    ${attachments}` : `
    SELECT link.to_node AS subject_id, a.assertion_id, a.property, a.context_id, a.language, a.operation,
      a.valid_to, a.recorded_sequence, candidate.value
    FROM candidates candidate
    CROSS JOIN LATERAL (
      SELECT assertion.* FROM assertion WHERE assertion_id=candidate.assertion_id
        AND context_id=1 AND (valid_to IS NULL OR valid_to>${instant})
    ) a
    CROSS JOIN LATERAL (
      SELECT subject.to_node
      FROM assertion_vertex_subject attachment JOIN edge subject ON subject.id=attachment.subject_edge_id
      WHERE attachment.assertion_id=a.assertion_id AND subject.to_node=ANY(${byId})
        AND subject.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject') OFFSET 0
    ) link`;
  // Fill control reads the database's root context at statement time. The sequence is unique across the graph.
  // Only opinions in a competing slot need their source to select the last assertion in each stream.
  const selected = fill
    ? `
    WITH eligible AS (
      SELECT *, CASE WHEN count(*) OVER (PARTITION BY subject_id,property,language)>1 THEN ${source('assertions')} END AS source
      FROM (${raw}) assertions
      ${byId === undefined ? `WHERE context_id=1 AND (valid_to IS NULL OR valid_to>${instant})` : ''}
    ), streams AS (
      SELECT DISTINCT ON (subject_id,property,language,source) * FROM eligible
      ORDER BY subject_id,property,language,source,recorded_sequence DESC
    )
    SELECT DISTINCT ON (subject_id,property,language) *, true AS selected FROM streams WHERE operation='assert'
    ORDER BY subject_id,property,language,recorded_sequence DESC`
    : assertionSelectionSql(`SELECT assertions.*,statement.uid::text AS id
      FROM (${raw}) assertions JOIN node statement ON statement.id=assertions.assertion_id`, { ...selector, currentValues: true }, parameter);
  if (byId !== undefined) {
    // The typed tables restrict the lookup to the requested completion fields. Retractions have no typed row.
    // The newest assertion wins directly unless it retracts its stream. Only those slots need source lineage.
    const typed = properties.map(property => `SELECT assertion_id,to_jsonb(value) AS value
      FROM "${assertionValueTableName(kind, 'vertex', property)}"`).join(' UNION ALL ');
    return `WITH candidates AS MATERIALIZED (
      ${typed}
      UNION ALL SELECT assertion_id,NULL::jsonb FROM assertion
        WHERE property=ANY(${fields}::text[]) AND operation='retract'
    ), eligible AS MATERIALIZED (${raw}), latest AS MATERIALIZED (
      SELECT DISTINCT ON (subject_id,property,language) * FROM eligible
      ORDER BY subject_id,property,language,recorded_sequence DESC
    ), retracted AS (
      SELECT e.*, ${source('e')} AS source
      FROM latest
      JOIN eligible e ON e.subject_id=latest.subject_id AND e.property=latest.property
        AND e.language IS NOT DISTINCT FROM latest.language
      WHERE latest.operation='retract'
    ), streams AS (
      SELECT DISTINCT ON (subject_id,property,language,source) * FROM retracted
      ORDER BY subject_id,property,language,source,recorded_sequence DESC
    ), selected AS (
      SELECT subject_id,property,recorded_sequence,value FROM latest WHERE operation='assert'
      UNION ALL
      SELECT * FROM (
        SELECT DISTINCT ON (subject_id,property,language) subject_id,property,recorded_sequence,value
        FROM streams WHERE operation='assert' ORDER BY subject_id,property,language,recorded_sequence DESC
      ) remaining
    )
    SELECT subject_id AS id, jsonb_object_agg(property, value ORDER BY recorded_sequence) AS properties
    FROM selected GROUP BY subject_id`;
  }
  if (fill) {
    const typedValues = properties.map(property => `
      SELECT selected.subject_id, selected.property, selected.recorded_sequence, to_jsonb(typed.value) AS value
      FROM selected
      CROSS JOIN LATERAL (
        SELECT value FROM "${assertionValueTableName(kind, 'vertex', property)}"
        WHERE assertion_id=selected.assertion_id OFFSET 0
      ) typed
      WHERE selected.selected AND selected.property=${parameter(property)}`).join(' UNION ALL ');
    return `WITH selected AS MATERIALIZED (${selected})
      SELECT subject_id AS id, jsonb_object_agg(property, value ORDER BY recorded_sequence) AS properties
      FROM (${typedValues}) typed
      GROUP BY subject_id`;
  }
  const values = properties.map(property => `
    SELECT to_jsonb(value) AS value FROM "${assertionValueTableName(kind, 'vertex', property)}"
    WHERE assertion_id=selected.assertion_id AND selected.property=${parameter(property)}`).join(' UNION ALL ');
  return `WITH selected AS MATERIALIZED (${selected})
    SELECT selected.subject_id AS id, jsonb_object_agg(selected.property, typed.value ORDER BY selected.recorded_sequence) AS properties
    FROM selected
    JOIN LATERAL (${values}) typed ON TRUE
    WHERE selected.selected
    GROUP BY selected.subject_id`;
}


export interface StoredAssertion extends AssertionRow {
  readonly subjectId: number;
  readonly selected?: boolean;
  readonly active?: boolean;
  readonly originalSubjectId?:number;
  readonly originalSubjectUid?:string;
  readonly author: string;
  readonly unit: string | null;
  readonly operationUid: string;
  readonly evidence: readonly string[];
  readonly evidenceAttachments: readonly { readonly targetUid: string; readonly locator: string; readonly key: Record<string, unknown> }[];
  readonly firstEvidenceLink?: { readonly id: string; readonly uid: string; readonly kind: string; readonly key: Record<string, unknown>; readonly discriminator: string; readonly supportSourceId?: string; readonly supportSourceKind?: string };
  readonly repositoryTargets: readonly { readonly uid: string; readonly key: Record<string, unknown> }[];
}

export interface RepositoryRelation {
  readonly edge: string;
  readonly direction: 'from' | 'to';
  readonly kinds: readonly string[];
}

export interface AssertionReadRequest {
  readonly sort: 'vertex' | 'edge';
  readonly kind: string;
  readonly properties: readonly string[];
  readonly repositoryKinds?: readonly (string | RepositoryRelation)[];
  /** An immutable key is projected only from the identity that holds the current contract's key. */
  readonly keyProperties?: readonly string[];
  readonly subjectIds?: readonly number[];
  /** Bound the raw identities before projecting assertions onto a merged subject. */
  readonly originalSubjectIds?: readonly number[];
  /** Candidates found by an indexed vertex field in the same statement. */
  readonly subjectLookups?: readonly { readonly field: string; readonly values: readonly string[] }[];
}

function assertionJSON(this: StoredAssertion): Omit<StoredAssertion, 'recordedSequence'> & { recordedSequence: string } {
  return { ...this, recordedSequence: this.recordedSequence.toString() };
}

export function assertionRevision(rows: readonly StoredAssertion[]): string {
  return String(rows.reduce((latest, row) => row.recordedSequence > latest ? row.recordedSequence : latest, 0n));
}

/** Numeric ids are internal joins only; all exposed identities are graph uids. */
export async function loadAssertions(executor: SqlExecutor, sort: 'vertex' | 'edge', kind: string, properties: readonly string[], subjectIds?: readonly number[], selector?: AssertionSqlSelector, projection?: 'values'): Promise<StoredAssertion[]> {
  return (await loadAssertionsBatch(executor, [{ sort, kind, properties, ...(subjectIds === undefined ? {} : { subjectIds }) }], selector, projection))[0]!;
}

/** One statement reads independent typed requests without merging their field or subject boundaries. */
export async function loadAssertionsBatch(executor: SqlExecutor, requests: readonly AssertionReadRequest[], selector?: AssertionSqlSelector, projection?: 'values'): Promise<StoredAssertion[][]> {
  return await withSpan('graph.assertions.read', { 'madarch.requests': requests.length, 'graph.kinds': JSON.stringify(requests.map(request => request.kind)), 'graph.subject.counts': JSON.stringify(requests.map(request => request.subjectIds?.length ?? -1)) }, async span => {
    const currentInstant = selector?.currentStatement === true ? 'statement_timestamp()' : 'transaction_timestamp()';
    const result: StoredAssertion[][] = requests.map(() => []);
    const parameters: unknown[] = [];
    const param = (value: unknown): string => { parameters.push(value); return `$${parameters.length}`; };
    const quote = (value: string): string => "'" + value.replaceAll("'", "''") + "'";
    const statements: string[] = [];
    // Values, lineage and repository targets are attached after selection: a row that is not chosen costs none.
    const valueBranches: string[] = [];
    const repositoryStatements: string[] = [];
    let unitParameter: string | undefined;
    /** One unit flag per narrowed row, counted by the statement that narrows it (0039 item 25). */
    const unitFlag = (): string => selector?.unitUids === undefined ? 'TRUE'
      : `EXISTS(SELECT 1 FROM edge unit_edge JOIN entity unit_kind ON unit_kind.id=unit_edge.entity_id AND unit_kind.name='system.assertion-unit' JOIN node unit_node ON unit_node.id=unit_edge.to_node WHERE unit_edge.from_node=a.assertion_id AND unit_node.uid=ANY(${unitParameter ??= `${param(selector.unitUids)}::uuid[]`}))`;
    for (const [requestIndex, { sort, kind, properties, subjectIds, originalSubjectIds, subjectLookups = [], repositoryKinds = [], keyProperties = [] }] of requests.entries()) {
      if (properties.length === 0 || subjectIds?.length === 0 || originalSubjectIds?.length === 0 || subjectLookups.some(lookup => lookup.values.length === 0)) continue;
      for (const property of properties) {
        if (selector?.existenceValuesOnly === true && property !== '$exists') continue;
        const table = assertionValueTableName(kind, sort, property);
        valueBranches.push(`SELECT CASE WHEN pg_typeof(value)::text='bigint' THEN to_jsonb(value::text) ELSE to_jsonb(value) END AS value,pg_typeof(value)::text AS value_type FROM "${table}" WHERE assertion_id=batches.assertion_id AND batches.property=${quote(property)} AND batches.request_index=${requestIndex}`);
      }
      const subjectJoin = sort === 'vertex'
        ? `JOIN assertion_vertex_subject attachment ON attachment.assertion_id=a.assertion_id
           JOIN edge subject_edge ON subject_edge.id=attachment.subject_edge_id
           JOIN node subject ON subject.id=subject_edge.to_node
           JOIN entity subject_kind ON subject_kind.id=subject.entity_id`
        : `JOIN assertion_edge_subject attachment ON attachment.assertion_id=a.assertion_id
           JOIN edge subject ON subject.id=attachment.edge_id
           JOIN entity subject_kind ON subject_kind.id=subject.entity_id
           JOIN node edge_from ON edge_from.id=subject.from_node
           JOIN node edge_to ON edge_to.id=subject.to_node`;
      const mergeExists = vertexKindPresentSql('system.merge');
      const projected = sort === 'vertex' && selector?.projectMergedSubjects;
      const projectsKey = projected && keyProperties.some(property => properties.includes(property));
      let mapped = 'subject.id';
      if (projected) {
        const at = `${param(selector.contexts?.[0] ?? 1)}::bigint,${selector.validAt === undefined ? currentInstant : param(selector.validAt)+'::timestamptz'},${selector.recordedAt === undefined ? currentInstant : param(selector.recordedAt)+'::timestamptz'}`;
        mapped = `graph_assertion_target(subject.id,a.assertion_id,${at})`;
        if (projectsKey) {
          const fields = `${param(keyProperties)}::text[]`;
          const target = `graph_merge_target(subject.id,${at})`;
          mapped = `CASE WHEN a.property=ANY(${fields}) THEN (
              SELECT CASE WHEN graph_identity_key_owner(canonical,${fields},${at})=subject.id THEN canonical.id END
              FROM node canonical WHERE canonical.id=${target}
            ) ELSE ${mapped} END`;
        }
      }
      // A subject's repository targets depend on the subject alone, so the batch answers them once per subject.
      for (const relation of repositoryKinds) {
        const legacy = typeof relation === 'string';
        const edgeKind = legacy ? relation : relation.edge;
        const origin = legacy || relation.direction === 'from' ? 'from_node' : 'to_node';
        const target = origin === 'from_node' ? 'to_node' : 'from_node';
        const kinds = legacy ? "'code.repository'" : relation.kinds.map(quote).join(',');
        if (kinds === '') continue;
        const literal = quote(edgeKind);
        repositoryStatements.push(`SELECT ${requestIndex}::integer AS request_index,e.id AS subject_id,e.id AS original_subject_id,e.${origin} AS original_subject_node,a.assertion_id,an.uid::text AS id,a.property,a.context_id,a.language,a.operation,a.valid_from,a.valid_to,a.recorded_at,a.recorded_sequence::text,v.value,
          (SELECT lineage.to_node::text FROM edge lineage JOIN entity lk ON lk.id=lineage.entity_id WHERE lineage.from_node=a.assertion_id AND lk.name='system.assertion-source') AS source,
          target.uid::text AS target_uid,target.key AS target_key
          FROM repository_subjects wanted
          CROSS JOIN LATERAL (
            SELECT e.id,e.from_node,e.to_node FROM edge e
            WHERE e.${origin}=wanted.original_subject_id AND e.entity_id=(SELECT id FROM entity WHERE name=${literal})
            OFFSET 0
          ) e
          JOIN node target ON target.id=e.${target} JOIN entity tk ON tk.id=target.entity_id
          JOIN assertion_edge_subject attachment ON attachment.edge_id=e.id JOIN assertion a ON a.assertion_id=attachment.assertion_id
          JOIN node an ON an.id=a.assertion_id LEFT JOIN "${assertionValueTableName(edgeKind, 'edge', '$exists')}" v ON v.assertion_id=a.assertion_id
          WHERE wanted.request_index=${requestIndex} AND tk.name IN (${kinds}) AND a.property='$exists'`);
      }
      const kindParameter = param(kind);
      const propertiesParameter = param(properties);
      const subjectsParameter = subjectIds === undefined ? undefined : param(subjectIds);
      const originalsParameter = originalSubjectIds === undefined ? undefined : param(originalSubjectIds);
      const lookups = subjectLookups.map(({ field, values }) => `SELECT e.to_node AS id
        FROM "${assertionValueTableName(kind, 'vertex', field)}" v
        JOIN assertion_vertex_subject s USING(assertion_id)
        JOIN edge e ON e.id=s.subject_edge_id
        WHERE v.value=ANY(${param(values)}::text[])`);
      const lookup = lookups.length === 0 ? undefined : `(SELECT DISTINCT id FROM (${lookups.join(' INTERSECT ')}) hits)`;
      const branches = projected ? [{ subject: 'subject.id', guard: `NOT ${mergeExists}` }, { subject: mapped, guard: mergeExists }] : [{ subject: mapped, guard: 'TRUE' }];
      for (const { subject, guard } of branches) {
        const indexedSubjects = sort === 'vertex' && (originalsParameter !== undefined ||
          (subject === 'subject.id' && (subjectsParameter !== undefined || lookup !== undefined)));
        // Keep a subject lookup from becoming a scan of every assertion of the kind: the row is followed from
        // its subject's assertion attachment, never pulled up into a scan keyed by the kind (madarch-64o5.176).
        const indexedMergedSubjects = sort === 'vertex' && subject !== 'subject.id' && subjectsParameter !== undefined;
        const assertionFrom = indexedMergedSubjects
          ? `(${vertexAssertionCandidatesSql(`SELECT unnest(${subjectsParameter}::bigint[])`)}) candidate
             CROSS JOIN LATERAL (SELECT * FROM assertion a WHERE a.assertion_id=candidate.assertion_id OFFSET 0) a
             ${subjectJoin}`
          : indexedSubjects
          ? `${lookup === undefined ? '' : `${lookup} candidates JOIN `}node subject ${lookup === undefined ? '' : 'ON subject.id=candidates.id '}JOIN entity subject_kind ON subject_kind.id=subject.entity_id
             CROSS JOIN LATERAL (SELECT e.id FROM edge e WHERE e.to_node=subject.id AND e.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject') OFFSET 0) subject_edge
             CROSS JOIN LATERAL (SELECT s.assertion_id FROM assertion_vertex_subject s WHERE s.subject_edge_id=subject_edge.id OFFSET 0) attachment
             CROSS JOIN LATERAL (SELECT * FROM assertion a WHERE a.assertion_id=attachment.assertion_id OFFSET 0) a`
          : `assertion a ${subjectJoin}`;
        statements.push(`SELECT ${requestIndex}::integer AS request_index, array_position(${propertiesParameter}::text[],assertion_rows.property) AS property_rank, assertion_rows.* FROM (
 SELECT a.assertion_id AS assertion_id, assertion_node.uid::text AS id, subject.id AS original_subject_id, subject.uid::text AS original_subject_uid, ${subject} AS subject_id, ${subject === 'subject.id' ? 'subject.uid::text' : `(SELECT uid::text FROM node WHERE id=${subject})`} AS subject_uid,
        ${sort === 'edge' ? 'edge_from.uid::text AS edge_from, edge_to.uid::text AS edge_to' : 'NULL::text AS edge_from, NULL::text AS edge_to'},
        a.property,a.context_id,a.language,a.operation,a.valid_from,a.valid_to,a.recorded_at,a.recorded_sequence::text,
        ${unitFlag()} AS unit_ok,
        (SELECT source_node.uid::text FROM edge source_edge JOIN node source_node ON source_node.id=source_edge.to_node
         WHERE source_edge.from_node=a.assertion_id AND source_edge.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')) AS source
        FROM ${assertionFrom} JOIN node assertion_node ON assertion_node.id=a.assertion_id
        WHERE ${guard} AND subject_kind.name=${kindParameter} AND a.property=ANY(${propertiesParameter}::text[])
          ${subjectsParameter !== undefined ? `AND (${subject})=ANY(${subjectsParameter}::bigint[])`
            : projectsKey && subject !== 'subject.id' ? `AND (${subject}) IS NOT NULL` : ''}
          ${originalsParameter === undefined ? '' : `AND subject.id=ANY(${originalsParameter}::bigint[])`}
        ${selector?.selectedOnly ? '' : `ORDER BY array_position(${propertiesParameter}::text[],a.property),a.recorded_sequence`}) assertion_rows`);
      }
    }
    if (statements.length === 0) {
      span.setAttributes({ 'graph.assertion.counts': JSON.stringify(result.map(rows => rows.length)), 'graph.existence.counts': JSON.stringify(result.map(() => 0)), 'graph.selected-existence.counts': JSON.stringify(result.map(() => 0)) });
      return result;
    }
    const diagnostics = selector?.diagnostics ?? process.env['MADARCH_TRACE_SELECTION'] === '1';
    const narrowed = statements.join(' UNION ALL ');
    const selection = selector === undefined ? narrowed
      : assertionSelectionSql(narrowed, { ...selector, rawUnitFlag: true, diagnostics }, param);
    // One subject's repository targets are one answer, whatever the number of its rows.
    // Start from each requested subject once and seek its repository edges by index. A semi-join from the edges
    // to all assertion rows can compare the two whole sets when PostgreSQL underestimates their cardinality.
    const repositories = repositoryStatements.length === 0 ? '' : `, repository_subjects AS MATERIALIZED (
      SELECT DISTINCT request_index,original_subject_id FROM batches
    ), repositories AS MATERIALIZED (
      SELECT r.request_index,r.original_subject_node,coalesce(jsonb_agg(jsonb_build_object('uid',r.target_uid,'key',r.target_key) ORDER BY r.subject_id),'[]'::jsonb) AS targets
      FROM (${assertionSelectionSql(repositoryStatements.join(' UNION ALL '), { ...(selector ?? {}), rawUnitFlag: false, diagnostics: false }, param)}) r
      WHERE r.selected AND r.value=TRUE
      GROUP BY r.request_index,r.original_subject_node)`;
    const includeEvidence = selector?.includeEvidence !== false;
    const firstEvidenceLink = selector?.firstEvidenceLink === true;
    // When selecting support values, the source is part of assertion identity while the author, unit, operation and
    // attached evidence are not read. Skip their per-assertion lookup and keep the same typed value and time bounds.
    const lineageColumns = projection === 'values'
      ? `NULL::text AS author,NULL::text AS unit,NULL::text AS operation_uid,ARRAY[]::text[] AS evidence,'[]'::jsonb AS evidence_attachments`
      : `lineage.author,lineage.unit,lineage.operation_uid,lineage.evidence,lineage.evidence_attachments${firstEvidenceLink ? ',lineage.first_evidence_link' : ''}`;
    const sql = `WITH batches AS MATERIALIZED (${selection})${repositories}
SELECT batches.*${selector?.currentInstallation ? ',batches.valid_from::text AS installation_start,batches.valid_to::text AS installation_end' : ''},${lineageColumns}${valueBranches.length === 0 ? ',NULL::jsonb AS value,NULL::text AS value_type' : ',value_row.value,value_row.value_type'}${repositories === '' ? ",'[]'::jsonb AS repository_targets" : ",coalesce(repositories.targets,'[]'::jsonb) AS repository_targets"}
  FROM batches${projection === 'values' ? '' : `
  LEFT JOIN LATERAL (
    SELECT (SELECT value FROM unnest(array_agg(target.uid::text) FILTER (WHERE k.name='system.assertion-author')) AS scalar(value)) AS author,
           (SELECT value FROM unnest(array_agg(target.uid::text ORDER BY lineage.id) FILTER (WHERE k.name='system.assertion-unit')) AS scalar(value) LIMIT 1) AS unit,
           (SELECT value FROM unnest(array_agg(target.uid::text ORDER BY lineage.id) FILTER (WHERE k.name='system.assertion-operation')) AS scalar(value) LIMIT 1) AS operation_uid,
           ${includeEvidence ? `coalesce(array_agg(DISTINCT target.uid::text COLLATE "C" ORDER BY target.uid::text COLLATE "C") FILTER (WHERE k.name='system.assertion-evidence'),ARRAY[]::text[]) AS evidence,
           coalesce(jsonb_agg(jsonb_build_object('targetUid',target.uid::text,'locator',lineage.discriminator,'key',target.key) ORDER BY target.uid,lineage.discriminator) FILTER (WHERE k.name='system.assertion-evidence'),'[]'::jsonb) AS evidence_attachments`
             : `ARRAY[]::text[] AS evidence,'[]'::jsonb AS evidence_attachments`}${firstEvidenceLink ? `,
           (array_agg(jsonb_build_object('id',target.id::text,'uid',target.uid::text,'kind',target_kind.name,'key',target.key,
                                        'discriminator',lineage.discriminator)
                      || CASE WHEN support_source.id IS NULL THEN '{}'::jsonb
                         ELSE jsonb_build_object('supportSourceId',support_source.id::text,'supportSourceKind',support_source_kind.name) END
                      ORDER BY lineage.discriminator,lineage.uid)
             FILTER (WHERE k.name='system.assertion-evidence'))[1] AS first_evidence_link` : ''}
    FROM edge lineage JOIN entity k ON k.id=lineage.entity_id JOIN node target ON target.id=lineage.to_node${firstEvidenceLink ? ` JOIN entity target_kind ON target_kind.id=target.entity_id
      LEFT JOIN edge support_edge ON support_edge.id=lineage.support_edge_id
      LEFT JOIN node support_source ON support_source.id=CASE WHEN support_edge.from_node=target.id THEN support_edge.to_node ELSE support_edge.from_node END
      LEFT JOIN entity support_source_kind ON support_source_kind.id=support_source.entity_id` : ''}
    WHERE lineage.from_node=batches.assertion_id
      AND k.name IN ('system.assertion-author','system.assertion-unit','system.assertion-operation'${includeEvidence || firstEvidenceLink ? ",'system.assertion-evidence'" : ''})
  ) lineage ON TRUE`}${valueBranches.length === 0 ? '' : `
  LEFT JOIN LATERAL (SELECT value,value_type FROM (${valueBranches.join(' UNION ALL ')}) v) value_row ON TRUE`}${repositories === '' ? '' : `
  LEFT JOIN repositories ON repositories.request_index=batches.request_index AND repositories.original_subject_node=batches.original_subject_id`}${selector?.currentValues === true ? `
  WHERE batches.active OR batches.selected` : ''}
  ORDER BY request_index,property_rank,recorded_sequence::bigint`;
    const { rows } = await executor.query<{
      request_index: number; selected?: boolean; active?: boolean; diagnostic_context?: boolean; diagnostic_recorded?: boolean; diagnostic_valid?: boolean; diagnostic_valid_before?: boolean; diagnostic_valid_after?: boolean; diagnostic_eligible?: boolean; diagnostic_stream?: boolean;
        id: string; assertion_id: string; unit_ok: boolean; original_subject_id: number; original_subject_uid: string; subject_id: number; subject_uid: string; edge_from: string | null; edge_to: string | null;
        property: string; context_id: number; language: string | null; source: string; author: string;
        unit: string | null; operation_uid: string; evidence: string[]; evidence_attachments: StoredAssertion['evidenceAttachments']; repository_targets: StoredAssertion['repositoryTargets']; value: unknown; value_type:string|null;
        first_evidence_link?: StoredAssertion['firstEvidenceLink'] | null;
        operation: 'assert' | 'retract'; valid_from: string | Date; valid_to: string | Date | null;
        recorded_at: string | Date; recorded_sequence: string;
        installation_start?: string; installation_end?: string | null;
    }>(sql, parameters);
    if (selector !== undefined && (selector.diagnostics ?? process.env['MADARCH_TRACE_SELECTION'] === '1')) {
      const count = (predicate: (row: typeof rows[number]) => boolean) => JSON.stringify(requests.map((_, index) => rows.filter(row => row.request_index === index && row.property === '$exists' && predicate(row)).length));
      span.setAttributes({
        'graph.existence.context-excluded.counts': count(row => row.diagnostic_context === false),
        'graph.existence.recorded-excluded.counts': count(row => row.diagnostic_recorded === false),
        'graph.existence.valid-excluded.counts': count(row => row.diagnostic_valid === false),
        'graph.existence.valid-before.counts': count(row => row.diagnostic_valid_before === true),
        'graph.existence.valid-after.counts': count(row => row.diagnostic_valid_after === true),
        'graph.existence.ineligible.counts': count(row => row.diagnostic_eligible === false),
        'graph.existence.outside-stream.counts': count(row => row.diagnostic_stream === false),
        'graph.existence.retract.counts': count(row => row.operation === 'retract'),
      });
    }
      const text = (value: string | Date): string => value instanceof Date ? value.toISOString() : value;
      for (const row of rows) {
        const request = requests[row.request_index]!;
        const assertion = {
        id: row.id, originalSubjectId: Number(row.original_subject_id), originalSubjectUid: row.original_subject_uid, ...(row.selected === undefined ? {} : { selected: row.selected, active: row.active! }),
        subject: request.sort === 'vertex' ? { type: 'vertex', uid: row.subject_uid } : { type: 'edge', id: row.subject_uid, kind: request.kind, from: row.edge_from!, to: row.edge_to! },
        subjectId: Number(row.subject_id), property: row.property, context: Number(row.context_id), language: row.language,
        source: row.source, author: row.author, unit: row.unit, operationUid: row.operation_uid, evidence: row.evidence, evidenceAttachments: row.evidence_attachments, repositoryTargets: row.repository_targets,
        ...(row.first_evidence_link == null ? {} : { firstEvidenceLink: row.first_evidence_link }),
        value: row.value_type === 'bigint' && typeof row.value === 'string' && Number.isSafeInteger(Number(row.value)) ? Number(row.value) : row.value_type==='timestamp with time zone'&&typeof row.value==='string' ? new Date(row.value).toISOString() : row.value instanceof Date ? row.value.toISOString() : row.value, operation: row.operation, validFrom: row.installation_start ?? text(row.valid_from), validTo: row.valid_to === null ? null : row.installation_end ?? text(row.valid_to),
        recordedAt: text(row.recorded_at), recordedSequence: BigInt(row.recorded_sequence),
      } satisfies StoredAssertion;
        Object.defineProperty(assertion, 'toJSON', { value: assertionJSON });
        result[row.request_index]!.push(assertion);
      }
    span.setAttributes({ 'graph.assertion.counts': JSON.stringify(result.map(rows => rows.length)), 'graph.existence.counts': JSON.stringify(result.map(rows => rows.filter(row => row.property === '$exists').length)), 'graph.selected-existence.counts': JSON.stringify(result.map(rows => rows.filter(row => row.selected && row.property === '$exists' && row.value === true).length)), 'graph.unselected-existence.counts': JSON.stringify(result.map(rows => rows.filter(row => row.property === '$exists' && !row.selected).length)), 'graph.inactive-existence.counts': JSON.stringify(result.map(rows => rows.filter(row => row.property === '$exists' && !row.active).length)) });
    return result;
  });
}

/** Build the same typed SQL without executing it, for page membership in its own statement. */
export async function assertionReadSql(requests: readonly AssertionReadRequest[], selector: AssertionSqlSelector = {}): Promise<{ sql: string; parameters: readonly unknown[] }> {
  let captured: { sql: string; parameters: readonly unknown[] } | undefined;
  await loadAssertionsBatch({ query: async <Row extends object>(sql: string, parameters?: readonly unknown[]) => { captured = { sql, parameters: parameters ?? [] }; return { rows: [] as Row[] }; } }, requests, selector);
  if (captured === undefined) throw new Error(`${import.meta.path}:201: assertion SQL requires at least one property`);
  return captured;
}

/** Active source existence, never historical identity presence (0039 items 25, 26 and 30).
 * Structural assertion lineage is attached to immutable headers, not recursively asserted.
 */
export function activeExistenceSql(sort: 'vertex' | 'edge', alias: string, kinds: readonly string[], options: { readonly validAt: string; readonly recordedAt: string; readonly contexts: readonly number[]; readonly contextRecordedThrough?: Readonly<Record<number, string | null>>; readonly resolvedAssertionIds?: readonly string[]; readonly projectMergedSubjects?: boolean }, structural: readonly string[] = []): string {
  const quote = (value: string): string => "'" + value.replaceAll("'", "''") + "'";
  if (!Number.isFinite(Date.parse(options.validAt)) || !Number.isFinite(Date.parse(options.recordedAt)) || options.contexts.length === 0 || options.contexts.some((id) => !Number.isSafeInteger(id)) || Object.entries(options.contextRecordedThrough ?? {}).some(([id, cutoff]) => !Number.isSafeInteger(Number(id)) || (cutoff !== null && (BigInt(cutoff) < 0n || BigInt(cutoff).toString() !== cutoff)))) throw new Error(`${import.meta.path}:96: invalid temporal selector`);
  const contexts = `ARRAY[${options.contexts.join(',')}]::bigint[]`;
  const sequenceFence = (alias: string): string => Object.entries(options.contextRecordedThrough ?? {}).filter(([, cutoff]) => cutoff !== null).map(([id, cutoff]) => `(${alias}.context_id<>${Number(id)} OR ${alias}.recorded_sequence<=${BigInt(cutoff!)})`).join(' AND ') || 'TRUE';
  const values = kinds.filter((kind) => !structural.includes(kind)).map((kind) => `SELECT v.assertion_id,v.value FROM "${assertionValueTableName(kind, sort, '$exists')}" v`);
  const structuralClause = sort === 'vertex'
    ? `(${alias}.entity_id=(SELECT id FROM entity WHERE name='system.assertion') AND EXISTS (SELECT 1 FROM assertion header WHERE header.assertion_id=${alias}.id AND header.context_id=ANY(${contexts}) AND header.recorded_at<=${quote(options.recordedAt)}::timestamptz AND ${sequenceFence('header')} AND header.valid_from<=${quote(options.validAt)}::timestamptz AND (header.valid_to IS NULL OR header.valid_to>${quote(options.validAt)}::timestamptz)))`
    : structural.length === 0 ? 'FALSE' : `${alias}.entity_id IN (SELECT id FROM entity WHERE name IN (${structural.map(quote).join(',')}))`;
  if (values.length === 0) return structuralClause;
  const attachment = sort === 'vertex' ? 'JOIN assertion_vertex_subject av ON av.assertion_id=a.assertion_id JOIN edge subject ON subject.id=av.subject_edge_id' : 'JOIN assertion_edge_subject av ON av.assertion_id=a.assertion_id';
  const originalSubject = sort === 'vertex' ? 'subject.to_node' : 'av.edge_id';
  const subject = sort === 'vertex' && options.projectMergedSubjects
    ? `graph_assertion_target(subject.to_node,a.assertion_id,${options.contexts[0]},${quote(options.validAt)}::timestamptz,${quote(options.recordedAt)}::timestamptz)` : originalSubject;
  const targetAssertions = sort === 'vertex'
    ? options.projectMergedSubjects
      ? vertexAssertionCandidatesSql(`SELECT ${alias}.id`)
      : `SELECT attachment.assertion_id FROM edge subject_edge CROSS JOIN LATERAL (SELECT s.assertion_id FROM assertion_vertex_subject s WHERE s.subject_edge_id=subject_edge.id OFFSET 0) attachment
         WHERE subject_edge.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject') AND subject_edge.to_node=${alias}.id`
    : `SELECT attachment.assertion_id FROM assertion_edge_subject attachment WHERE attachment.edge_id=${alias}.id`;
  return `(${structuralClause} OR EXISTS (WITH target_assertions AS MATERIALIZED (${targetAssertions}), eligible AS (
    SELECT a.*,an.uid,v.value,s.to_node AS source,${originalSubject} AS original_subject,array_position(${contexts},a.context_id) AS layer
    FROM target_assertions target CROSS JOIN LATERAL (SELECT header.* FROM assertion header WHERE header.assertion_id=target.assertion_id OFFSET 0) a JOIN node an ON an.id=a.assertion_id ${attachment}
    LEFT JOIN (${values.join(' UNION ALL ')}) v ON v.assertion_id=a.assertion_id
    JOIN edge s ON s.from_node=a.assertion_id AND s.entity_id=(SELECT id FROM entity WHERE name='system.assertion-source')
    WHERE ${subject}=${alias}.id AND a.property='$exists' AND a.context_id=ANY(${contexts}) AND a.recorded_at<=${quote(options.recordedAt)}::timestamptz AND ${sequenceFence('a')}
  ), layers AS (SELECT eligible.*,min(layer) OVER (PARTITION BY original_subject,source) AS nearest FROM eligible),
  streams AS (SELECT DISTINCT ON (original_subject,source) * FROM layers WHERE layer=nearest AND valid_from<=${quote(options.validAt)}::timestamptz AND (valid_to IS NULL OR valid_to>${quote(options.validAt)}::timestamptz) ORDER BY original_subject,source,recorded_sequence DESC)
  SELECT 1 FROM (SELECT DISTINCT ON (language) * FROM streams WHERE operation='assert'
    ORDER BY language,(uid=ANY(ARRAY[${(options.resolvedAssertionIds ?? []).map(quote).join(',')}]::uuid[])) DESC,valid_from DESC,recorded_sequence DESC,uid::text COLLATE "C" DESC) selected WHERE value=TRUE))`;
}

export function vertexAssertionCandidatesSql(seeds: string): string {
  return `WITH candidate_subjects AS (${mergePeersSql(seeds)})
    SELECT attachment.assertion_id FROM candidate_subjects near
    CROSS JOIN LATERAL (
      SELECT id FROM edge WHERE to_node=near.id AND entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject') OFFSET 0
    ) subject
    CROSS JOIN LATERAL (
      SELECT assertion_id FROM assertion_vertex_subject WHERE subject_edge_id=subject.id OFFSET 0
    ) attachment
    UNION ${mergeAllocationAssertionsSql('candidate_subjects')}`;
}

/**
 * The same active subjects `activeExistenceSql` finds, as one set (decision 0039, item 25): the picks are computed once
 * for every subject instead of once per candidate row, which is what a count or a membership test over a whole kind
 * reads. The selection keeps item 25's order — pinned base, nearest source layer, recorded and valid time, the language
 * tie-break, and the resolved assertion first — so a subject is in the set exactly when `activeExistenceSql` would say
 * the same thing for it. Rows are `subject_id`, a node id for vertices and an edge id for edges.
 */
export function activeSubjectsSql(sort: 'vertex' | 'edge', kinds: readonly string[], options: { readonly validAt: string; readonly recordedAt: string; readonly contexts: readonly number[]; readonly contextRecordedThrough?: Readonly<Record<number, string | null>>; readonly resolvedAssertionIds?: readonly string[]; readonly projectMergedSubjects?: boolean; readonly structuralSubjects?: boolean; readonly edgeCandidates?: string; readonly vertexCandidates?: string; readonly batchSelection?: boolean; readonly includeKind?: boolean }, structural: readonly string[] = []): string {
  const quote = (value: string): string => "'" + value.replaceAll("'", "''") + "'";
  if (!Number.isFinite(Date.parse(options.validAt)) || !Number.isFinite(Date.parse(options.recordedAt)) || options.contexts.length === 0 || options.contexts.some((id) => !Number.isSafeInteger(id)) || Object.entries(options.contextRecordedThrough ?? {}).some(([id, cutoff]) => !Number.isSafeInteger(Number(id)) || (cutoff !== null && (BigInt(cutoff) < 0n || BigInt(cutoff).toString() !== cutoff)))) throw new Error(`${import.meta.path}:96: invalid temporal selector`);
  const contexts = `ARRAY[${options.contexts.join(',')}]::bigint[]`;
  const sequenceFence = (alias: string): string => Object.entries(options.contextRecordedThrough ?? {}).filter(([, cutoff]) => cutoff !== null).map(([id, cutoff]) => `(${alias}.context_id<>${Number(id)} OR ${alias}.recorded_sequence<=${BigInt(cutoff!)})`).join(' AND ') || 'TRUE';
  // Unmerged vertex counts can carry the kind from the typed existence row.
  const withKind = options.includeKind === true && sort === 'vertex' && !options.projectMergedSubjects && options.structuralSubjects === false;
  const kindColumn = withKind ? ', kind' : '';
  const values = kinds.filter((kind) => !structural.includes(kind)).map((kind) =>
    `SELECT v.assertion_id,v.value${withKind ? `,${quote(kind)}::text AS kind` : ''} FROM "${assertionValueTableName(kind, sort, '$exists')}" v`);
  // A structural assertion header is its own subject: its lineage is attached to the immutable header, not asserted.
  // The headers are the assertion table itself, so the rule reads them once instead of asking the question per vertex.
  // A caller whose kinds are never `system.assertion` says so, and its answer skips the headers (this is the only
  // difference the switch makes: every other row is the same one the correlated test selects).
  const structuralKinds = structural.filter((kind) => kinds.includes(kind));
  const vertexCandidates = sort === 'vertex' ? options.vertexCandidates : undefined;
  const structuralSet = sort === 'vertex'
    ? options.structuralSubjects === false ? '' : `SELECT header.assertion_id AS subject_id FROM assertion header JOIN node header_node ON header_node.id=header.assertion_id WHERE header_node.entity_id=(SELECT id FROM entity WHERE name='system.assertion') AND header.context_id=ANY(${contexts}) AND header.recorded_at<=${quote(options.recordedAt)}::timestamptz AND ${sequenceFence('header')} AND header.valid_from<=${quote(options.validAt)}::timestamptz AND (header.valid_to IS NULL OR header.valid_to>${quote(options.validAt)}::timestamptz)${vertexCandidates === undefined ? '' : ` AND header.assertion_id IN (${vertexCandidates})`}`
    : structuralKinds.length === 0 ? '' : `SELECT e.id AS subject_id FROM edge e WHERE e.entity_id IN (SELECT id FROM entity WHERE name IN (${structuralKinds.map(quote).join(',')}))${options.edgeCandidates === undefined ? '' : ` AND e.id IN (${options.edgeCandidates})`}`;
  if (values.length === 0) return structuralSet;
  const kindFilter = `ARRAY(SELECT id FROM entity WHERE name=ANY(ARRAY[${kinds.map(quote).join(',')}]::text[]))`;
  const edgeCandidates = sort === 'edge' ? options.edgeCandidates : undefined;
  const originalSubject = sort === 'vertex' ? 'subject.to_node' : edgeCandidates === undefined ? 'subject.edge_id' : 'held.id';
  // A merge can move a statement to a different subject before its stream is selected.
  const projected = sort === 'vertex' && options.projectMergedSubjects
    ? `graph_assertion_target(${originalSubject},a.assertion_id,${options.contexts[0]},${quote(options.validAt)}::timestamptz,${quote(options.recordedAt)}::timestamptz)` : originalSubject;
  const eligibleHeader = (alias: string): string => `${alias}.property='$exists' AND ${alias}.context_id=ANY(${contexts})
    AND ${alias}.recorded_at<=${quote(options.recordedAt)}::timestamptz AND ${sequenceFence(alias)}`;
  const typedValues = values.join(' UNION ALL ');
  const batch = options.batchSelection === true;
  // A typed value belongs to its subject's kind by the graph constraints. A retraction has no typed value
  // and must be checked against the requested kinds at the attachment.
  const seed = vertexCandidates !== undefined
    ? `FROM (${options.projectMergedSubjects
      ? vertexAssertionCandidatesSql(vertexCandidates)
      : `SELECT own.assertion_id FROM (${vertexCandidates}) held(id)
         JOIN edge link ON link.to_node=held.id AND link.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')
         JOIN assertion_vertex_subject own ON own.subject_edge_id=link.id`}) candidates
      JOIN assertion a USING (assertion_id)
      JOIN assertion_vertex_subject attachment USING (assertion_id)
      JOIN edge subject ON subject.id=attachment.subject_edge_id
      LEFT JOIN LATERAL (
        SELECT value FROM (${typedValues}) typed WHERE typed.assertion_id=a.assertion_id
      ) v ON true`
    : edgeCandidates === undefined
    ? `FROM (
        ${typedValues}
        UNION ALL SELECT assertion_id,NULL::boolean${withKind ? ',NULL::text' : ''} FROM assertion WHERE ${eligibleHeader('assertion')} AND operation='retract'
      ) v
      CROSS JOIN LATERAL (
        SELECT * FROM assertion WHERE assertion_id=v.assertion_id AND ${eligibleHeader('assertion')}
        ${batch ? '' : 'OFFSET 0'}
      ) a
      CROSS JOIN LATERAL (
        ${sort === 'vertex'
          ? `SELECT link.to_node FROM assertion_vertex_subject attachment
             JOIN edge link ON link.id=attachment.subject_edge_id
             WHERE attachment.assertion_id=a.assertion_id
               AND (v.value IS NOT NULL OR EXISTS (SELECT 1 FROM node WHERE id=link.to_node AND entity_id=ANY(${kindFilter})))
               AND link.entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject')`
          : `SELECT attachment.edge_id FROM assertion_edge_subject attachment
             WHERE attachment.assertion_id=a.assertion_id
               AND (v.value IS NOT NULL OR EXISTS (SELECT 1 FROM edge WHERE id=attachment.edge_id AND entity_id=ANY(${kindFilter})))`}
        OFFSET 0
      ) subject`
    : `FROM (${edgeCandidates}) held(id)
      CROSS JOIN LATERAL (
        SELECT assertion.* FROM assertion_edge_subject attachment
        JOIN assertion ON assertion.assertion_id=attachment.assertion_id
        WHERE attachment.edge_id=held.id AND ${eligibleHeader('assertion')} ${batch ? '' : 'OFFSET 0'}
      ) a
      LEFT JOIN LATERAL (
        SELECT value FROM (${typedValues}) typed WHERE typed.assertion_id=a.assertion_id ${batch ? '' : 'OFFSET 0'}
      ) v ON true`;
  const resolved = options.resolvedAssertionIds?.length
    ? `SELECT id FROM node WHERE uid=ANY(ARRAY[${options.resolvedAssertionIds.map(quote).join(',')}]::uuid[])`
    : 'SELECT NULL::bigint WHERE false';
  const oneContext = options.contexts.length === 1;
  // In one context, a subject with only true assertions is active if any of its streams is valid. Only subjects
  // with a false assertion or a retraction need source lineage and ranked stream selection.
  const usePositiveSet = oneContext && sort === 'vertex';
  const sourceKind = "(SELECT id FROM entity WHERE name='system.assertion-source')";
  const valid = `valid_from<=${quote(options.validAt)}::timestamptz
    AND (valid_to IS NULL OR valid_to>${quote(options.validAt)}::timestamptz)`;
  const asserted = `WITH opinions AS ${usePositiveSet ? 'MATERIALIZED' : ''} (
    SELECT a.assertion_id,a.language,a.operation,a.valid_from,a.valid_to,a.recorded_sequence,a.assertion_id IN (${resolved}) AS resolved,v.value${withKind ? ',v.kind' : ''},
      ${originalSubject} AS original_subject,${projected} AS subject_node${oneContext ? '' : `,array_position(${contexts},a.context_id) AS layer`}
    ${seed}
    ${vertexCandidates !== undefined ? `WHERE ${eligibleHeader('a')} AND (a.operation='retract' OR v.value IS NOT NULL)`
      : edgeCandidates === undefined ? '' : "WHERE a.operation='retract' OR v.value IS NOT NULL"}
  )${usePositiveSet ? `, needs_selection AS MATERIALIZED (
    SELECT DISTINCT subject_node FROM opinions WHERE value IS DISTINCT FROM TRUE OR operation<>'assert'
  ), supported AS (
    SELECT DISTINCT opinion.subject_node${kindColumn} FROM opinions opinion
    WHERE opinion.value IS TRUE AND ${valid}
      AND (opinion.subject_node IN (SELECT subject_node FROM needs_selection)) IS NOT TRUE
      AND EXISTS (SELECT 1 FROM edge WHERE from_node=opinion.assertion_id AND entity_id=${sourceKind}
        ${batch ? '' : 'OFFSET 0'})
  )` : ''}, eligible AS (
    SELECT opinion.*, s.to_node AS source FROM opinions opinion
    CROSS JOIN LATERAL (
      SELECT to_node FROM edge WHERE from_node=opinion.assertion_id AND entity_id=${sourceKind} OFFSET 0
    ) s
    ${usePositiveSet ? 'WHERE (opinion.subject_node IN (SELECT subject_node FROM needs_selection)) IS TRUE' : ''}
  )${oneContext ? '' : ', layers AS (SELECT eligible.*,min(layer) OVER (PARTITION BY original_subject,source,subject_node) AS nearest FROM eligible)'},
  streams AS (SELECT DISTINCT ON (original_subject,source,subject_node) *
    FROM ${oneContext ? 'eligible' : 'layers'} WHERE ${oneContext ? '' : 'layer=nearest AND '}${valid}
    ORDER BY original_subject,source,subject_node,recorded_sequence DESC),
  selected AS (SELECT DISTINCT ON (subject_node,language) * FROM streams WHERE operation='assert'
    ORDER BY subject_node,language,resolved DESC,valid_from DESC,recorded_sequence DESC)
  SELECT DISTINCT subject_node AS subject_id${kindColumn} FROM selected WHERE value=TRUE
  ${usePositiveSet ? `UNION ALL SELECT subject_node AS subject_id${kindColumn} FROM supported` : ''}`;
  return structuralSet === '' ? asserted : `(${asserted}) UNION (${structuralSet})`;
}
