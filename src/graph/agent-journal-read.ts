/** The page journal is a projection of the entity's assertion history in the GraphQL transaction. */
import { withSpan } from '../obs/trace.js';
import type { SqlExecutor } from '../sql-driver.js';
import type { PublishedEdge, PublishedKind } from '../graphql/manifest.js';
import { visibleSourcePath } from '../knowledge/product-pinned-source.js';
import { activeExistenceSql, loadAssertions, loadAssertionsBatch, type AssertionReadRequest, type AssertionSqlSelector, type StoredAssertion } from './assertion-read.js';
import { assertionValueTableName, type GraphContract } from './contract.js';
import { edgeRowsIn, readRecordsIn, readSubjectsByValueIn } from './fill-state.js';
import { byCodePoint } from '../model/order.js';
import type { QuestionProjection } from '../knowledge/question-projection.js';
import {
  AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ENTRY,
  AGENT_JOURNAL_ENTRY_ASSERTION, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT,
} from './agent-journal.js';

/** One question a run's own agent attempts opened, as its page links it (ALX-3472). */
export interface RunQuestion {
  /** The question vertex's kind and stable uid: the app addresses its page by the kind and the id. */
  readonly kind: string;
  readonly uid: string;
  /** The agent's own words, exactly as it wrote them. */
  readonly text: string;
  /** The person's answer, once one stands; null while the question waits. */
  readonly answer: string | null;
  /** The unit whose attempt asked it, as the run names it. */
  readonly unit: string;
}

interface Snapshot extends AssertionSqlSelector {
  readonly validAt: string;
  readonly recordedAt: string;
  readonly contexts: readonly number[];
}

interface JournalSnapshot {
  readonly tx: SqlExecutor;
  readonly snapshot: Snapshot;
  readonly activeQuestionEdge: string;
  readonly file: {
    readonly kind: PublishedKind;
    readonly blob: string;
    readonly path: string;
    readonly removedAt?: string;
    readonly exclusions: readonly string[];
  } | undefined;
  readonly question: { readonly kind: string; readonly text: string; readonly answer?: string; readonly resolvedAt?: string } | undefined;
  readonly relations: readonly PublishedEdge[];
  readonly vertexKinds: readonly string[];
  author(uid: string): Promise<unknown>;
}

function selectedFields(rows: readonly StoredAssertion[]): Map<number, Map<string, StoredAssertion>> {
  const subjects = new Map<number, Map<string, StoredAssertion>>();
  for (const row of rows) {
    if (!row.selected) continue;
    let fields = subjects.get(row.subjectId);
    if (fields === undefined) {
      fields = new Map();
      subjects.set(row.subjectId, fields);
    }
    fields.set(JSON.stringify([row.property, row.language]), row);
  }
  return subjects;
}

function field(fields: ReadonlyMap<string, StoredAssertion> | undefined, name: string, languages: readonly (string | null)[] = [null]): StoredAssertion | undefined {
  for (const language of languages) {
    const row = fields?.get(JSON.stringify([name, language]));
    if (row !== undefined) return row;
  }
}

function cutoff(snapshot: Snapshot, context: number): bigint | null {
  const value = snapshot.contextRecordedThrough?.[context];
  return value == null ? null : BigInt(value);
}

function recordedInSnapshot(row: StoredAssertion, snapshot: Snapshot): boolean {
  const through = cutoff(snapshot, row.context);
  return snapshot.contexts.includes(row.context) && (through === null || row.recordedSequence <= through) &&
    Date.parse(row.recordedAt) <= Date.parse(snapshot.recordedAt);
}

async function journalQuery<Row extends Record<string, unknown>>(tx: SqlExecutor, scope: string, sql: string, params: readonly unknown[]) {
  return await withSpan(`graph.agent-journal.${scope}`, {}, () => tx.query<Row>(sql, params));
}

/** Follow only the target set's merge memberships, including undone merges that can reallocate its assertions. */
async function journalMembers(tx: SqlExecutor, targets: readonly number[], merged: boolean): Promise<readonly number[]> {
  if (!merged) return targets;
  const { rows } = await journalQuery<{ id: string }>(tx, 'members', `
    WITH RECURSIVE members(id) AS (
      SELECT unnest($1::bigint[])
      UNION
      SELECT sibling.to_node FROM members
      JOIN edge membership ON membership.to_node=members.id
        AND membership.entity_id=(SELECT id FROM entity WHERE name='system.merge-member')
      JOIN edge sibling ON sibling.from_node=membership.from_node AND sibling.entity_id=membership.entity_id
    )
    SELECT id::text FROM members`, [targets]);
  return rows.map(row => Number(row.id));
}

function assertionText(row: StoredAssertion | undefined): string | null {
  if (row === undefined || row.operation === 'retract') return null;
  return typeof row.value === 'string' ? row.value : JSON.stringify(row.value) ?? null;
}

function compactValue(value: string | null, at: number): string | null {
  const width = 240;
  if (value === null || value.length <= width) return value;
  let start = Math.max(0, at - 80);
  const first = value.charCodeAt(start);
  if (first >= 0xDC00 && first <= 0xDFFF) start -= 1;
  const left = start === 0 ? '' : '…';
  let end = start + width - left.length;
  if (end >= value.length) return left + value.slice(start);
  end -= 1;
  const last = value.charCodeAt(end - 1);
  if (last >= 0xD800 && last <= 0xDBFF) end -= 1;
  return left + value.slice(start, end) + '…';
}

function compactChange(previous: StoredAssertion | undefined, row: StoredAssertion) {
  const before = assertionText(previous);
  const after = assertionText(row);
  let at = 0;
  if (before !== null && after !== null && before !== after) {
    const length = Math.min(before.length, after.length);
    while (at < length && before[at] === after[at]) at += 1;
  }
  return { before: compactValue(before, at), after: compactValue(after, at) };
}

function compareSequence(left: StoredAssertion, right: StoredAssertion): number {
  return left.recordedSequence < right.recordedSequence ? -1 : left.recordedSequence > right.recordedSequence ? 1 : 0;
}

function lastValueAt(history: readonly StoredAssertion[], at: number): StoredAssertion | undefined {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const row = history[index]!;
    if (Date.parse(row.validFrom) <= at && (row.validTo === null || Date.parse(row.validTo) > at)) return row;
  }
}

/** A diff compares the same field, language and source at the event's effective time. */
function previousValues(rows: readonly StoredAssertion[], wanted: ReadonlySet<string>, snapshot: Snapshot): Map<string, StoredAssertion> {
  const streams = new Map<string, Map<number, Map<number, StoredAssertion[]>>>();
  const previous = new Map<string, StoredAssertion>();
  for (const row of rows) {
    const key = JSON.stringify([row.subject.type, row.subjectId, row.property, row.language, row.source]);
    const stream = streams.get(key) ?? new Map<number, Map<number, StoredAssertion[]>>();
    streams.set(key, stream);
    if (wanted.has(row.id)) {
      const at = Date.parse(row.validFrom);
      let selected: StoredAssertion | undefined;
      for (const origin of stream.values()) {
        // The nearest recorded layer shadows its parents for this original subject even outside its validity interval.
        const nearest = snapshot.contexts.find(layer => origin.has(layer));
        const prior = nearest === undefined ? undefined : lastValueAt(origin.get(nearest)!, at);
        if (prior?.operation !== 'assert') continue;
        if (selected === undefined || Date.parse(prior.validFrom) > Date.parse(selected.validFrom) ||
          (Date.parse(prior.validFrom) === Date.parse(selected.validFrom) && compareSequence(prior, selected) > 0)) selected = prior;
      }
      if (selected !== undefined) previous.set(row.id, selected);
    }
    const original = row.originalSubjectId ?? row.subjectId;
    const origin = stream.get(original) ?? new Map<number, StoredAssertion[]>();
    const history = origin.get(row.context) ?? [];
    history.push(row);
    origin.set(row.context, history);
    stream.set(original, origin);
  }
  return previous;
}

async function readAttempts(tx: SqlExecutor, history: readonly StoredAssertion[], snapshot: Snapshot) {
  // loadAssertionsBatch names the first system.assertion-operation edge by edge.id. A confirmation leaves that edge alone.
  const operations = [...new Set(history.map(row => row.operationUid).filter(uid => uid != null))];
  if (operations.length === 0) return { byOperation: new Map<string, number>(), fields: new Map<number, Map<string, StoredAssertion>>() };
  const { rows } = await journalQuery<{ operation: string; attempt: string }>(tx, 'attempts', `
    SELECT operation.uid::text AS operation, link.to_node::text AS attempt
    FROM node operation
    JOIN edge link ON link.from_node=operation.id AND link.entity_id=(SELECT id FROM entity WHERE name=$2)
    WHERE operation.uid=ANY($1::uuid[]) AND link.context_id=ANY($3::bigint[])`,
  [operations, AGENT_JOURNAL_ATTEMPT_OPERATION, snapshot.contexts]);
  const byOperation = new Map(rows.map(row => [row.operation, Number(row.attempt)]));
  const ids = [...new Set(byOperation.values())];
  const fields = selectedFields(await loadAssertions(tx, 'vertex', AGENT_JOURNAL_ATTEMPT,
    ['$exists', 'run_name', 'unit_name', 'job_attempt', 'dropped'], ids, { ...snapshot, projectMergedSubjects: false, currentValues: true }));
  return { byOperation, fields };
}

async function readFilePaths(options: JournalSnapshot, uids: readonly string[], languages: readonly (string | null)[]) {
  const { tx, snapshot, file } = options;
  const paths = new Map<string, string>();
  if (file === undefined || uids.length === 0) return paths;
  const { rows } = await journalQuery<{ id: string; uid: string }>(tx, 'file-targets', `
    SELECT n.id::text, n.uid::text
    FROM node n
    WHERE n.uid=ANY($1::uuid[]) AND n.entity_id=(SELECT id FROM entity WHERE name=$2)
      AND CASE WHEN $3::boolean THEN graph_merge_target(n.id,$4::bigint,$5::timestamptz,$6::timestamptz)=n.id ELSE true END`,
  [uids, file.kind.name, snapshot.projectMergedSubjects === true, snapshot.contexts[0], snapshot.validAt, snapshot.recordedAt]);
  const targets = rows.map(row => Number(row.id));
  if (targets.length === 0) return paths;
  // Start the assertion scan from these identities and their aliases, even when projection is enabled.
  const members = await journalMembers(tx, targets, snapshot.projectMergedSubjects === true);
  const properties = ['$exists', file.path, ...(file.removedAt === undefined ? [] : [file.removedAt])];
  const [values] = await loadAssertionsBatch(tx, [{
    sort: 'vertex', kind: file.kind.name, properties, subjectIds: targets, originalSubjectIds: members,
    unprojectedProperties: file.kind.key,
  }], { ...snapshot, currentValues: true });
  const fields = selectedFields(values!);
  for (const row of rows) {
    const held = fields.get(Number(row.id));
    if (field(held, '$exists')?.value !== true) continue;
    if (file.removedAt !== undefined && field(held, file.removedAt)?.value != null) continue;
    const path = field(held, file.path, languages)?.value;
    if (typeof path === 'string' && visibleSourcePath(path, file.exclusions)) paths.set(row.uid, path);
  }
  return paths;
}

async function readEntries(options: JournalSnapshot, ids: readonly number[], languages: readonly (string | null)[]) {
  const { tx, snapshot, file } = options;
  if (ids.length === 0) return [];
  const { rows } = await journalQuery<{ entry: string; attempt: string; target: string | null }>(tx, 'entries', `
    SELECT link.from_node::text AS entry, link.to_node::text AS attempt, target.uid::text AS target
    FROM edge link
    LEFT JOIN LATERAL (
      SELECT subject.uid
      FROM edge observed
      JOIN assertion fact ON fact.assertion_id=observed.to_node
      JOIN assertion_vertex_subject attachment ON attachment.assertion_id=fact.assertion_id
      JOIN edge subject_link ON subject_link.id=attachment.subject_edge_id
      JOIN node subject ON subject.id=subject_link.to_node AND subject.entity_id=(SELECT id FROM entity WHERE name=$6)
      WHERE observed.from_node=link.from_node AND observed.entity_id=(SELECT id FROM entity WHERE name=$3)
        AND observed.context_id=ANY($4::bigint[]) AND fact.context_id=ANY($4::bigint[])
        AND fact.property=$7 AND fact.operation='assert' AND fact.recorded_at<=$5::timestamptz
        AND fact.valid_from<=$8::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_each_text($9::jsonb) fence
          WHERE fence.key::bigint=fact.context_id AND fact.recorded_sequence>fence.value::bigint
        )
      ORDER BY observed.id LIMIT 1
    ) target ON true
    WHERE link.to_node=ANY($1::bigint[]) AND link.entity_id=(SELECT id FROM entity WHERE name=$2)
      AND link.context_id=ANY($4::bigint[])`,
  [ids, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_ENTRY_ASSERTION, snapshot.contexts, snapshot.recordedAt,
    file?.kind.name ?? null, file?.blob ?? null, snapshot.validAt, JSON.stringify(snapshot.contextRecordedThrough ?? {})]);
  const fields = selectedFields(await loadAssertions(tx, 'vertex', AGENT_JOURNAL_ENTRY,
    ['$exists', 'position', 'kind', 'state', 'tool', 'label'], rows.map(row => Number(row.entry)),
    { ...snapshot, projectMergedSubjects: false, currentValues: true }));
  const entries = rows.flatMap(row => {
    const held = fields.get(Number(row.entry));
    const position = field(held, 'position')?.value;
    const kind = field(held, 'kind')?.value;
    if (field(held, '$exists')?.value !== true || typeof position !== 'number' || (kind !== 'plan-step' && kind !== 'tool-call')) return [];
    return [{ attempt: Number(row.attempt), target: row.target, position, kind, state: field(held, 'state')?.value ?? null,
      tool: field(held, 'tool')?.value ?? null, label: field(held, 'label')?.value ?? null }];
  });
  const targets = [...new Set(entries.flatMap(row => row.target === null ? [] : [row.target]))];
  const paths = await readFilePaths(options, targets, languages);
  return entries.map(({ target, ...entry }) => ({ ...entry, path: target === null ? null : paths.get(target) ?? null }))
    .sort((left, right) => left.position - right.position);
}

async function readQuestions(options: JournalSnapshot, page: number, members: readonly number[], languages: readonly (string | null)[]) {
  const { tx, snapshot, question } = options;
  if (question === undefined) return [];
  const { rows } = await journalQuery<{ id: string; uid: string }>(tx, 'questions', `
    SELECT DISTINCT q.id::text, q.uid::text
    FROM unnest($1::bigint[]) member(id)
    JOIN edge e ON e.to_node=member.id AND e.entity_id=(SELECT id FROM entity WHERE name='question-about')
    JOIN node q ON q.id=e.from_node AND q.entity_id=(SELECT id FROM entity WHERE name=$6)
    WHERE graph_edge_endpoint(e.id,e.to_node,'to',$2::bigint,$3::timestamptz,$4::timestamptz)=$5::bigint
      AND ${options.activeQuestionEdge}
    ORDER BY q.uid::text`,
  [members, snapshot.contexts[0], snapshot.validAt, snapshot.recordedAt, page, question.kind]);
  const names = ['$exists', question.text, question.answer, question.resolvedAt].filter(name => name !== undefined);
  const fields = selectedFields(await loadAssertions(tx, 'vertex', question.kind, names,
    rows.map(row => Number(row.id)), { ...snapshot, projectMergedSubjects: false, currentValues: true }));
  return (await Promise.all(rows.map(async row => {
    const held = fields.get(Number(row.id));
    const text = field(held, question.text, languages)?.value;
    if (field(held, '$exists')?.value !== true || typeof text !== 'string') return null;
    const answer = question.answer === undefined ? undefined : field(held, question.answer, languages);
    const resolvedAt = question.resolvedAt === undefined ? undefined : field(held, question.resolvedAt)?.value;
    const answered = typeof answer?.value === 'string' && answer.value !== '';
    return { id: row.uid, kind: question.kind, text, response: answered ? answer.value : null, resolvedAt: answered ? resolvedAt ?? null : null,
      answerAuthor: answered && answer.author != null ? await options.author(answer.author) : null };
  }))).filter(row => row !== null);
}

async function visibleRelationTargets(
  { tx, snapshot }: JournalSnapshot, rows: readonly { target: string; target_kind: string }[],
): Promise<ReadonlySet<number>> {
  const visible = new Set<number>();
  const targets = new Set<number>();
  const kinds = new Set<string>();
  for (const row of rows) {
    const id = Number(row.target);
    if (row.target_kind === 'system.assertion') {
      // The relation query already checked the assertion header in this snapshot.
      visible.add(id);
      continue;
    }
    targets.add(id);
    kinds.add(row.target_kind);
  }
  if (targets.size === 0) return visible;
  const merged = snapshot.projectMergedSubjects === true;
  const members = await journalMembers(tx, [...targets], merged);
  const params: unknown[] = [members, snapshot.contexts, snapshot.validAt, snapshot.recordedAt, [...targets], merged,
    JSON.stringify(snapshot.contextRecordedThrough ?? {}), snapshot.resolvedAssertionIds ?? []];
  const values = [...kinds].map(kind => `SELECT 1 FROM "${assertionValueTableName(kind, 'vertex', '$exists')}"
    WHERE selected.kind=$${params.push(kind)}::text AND assertion_id=selected.assertion_id AND value=TRUE`);
  // Match activeExistenceSql: a source keeps one existence stream per original subject.
  // Use the surviving assertions' languages only when choosing between sources.
  const { rows: active } = await journalQuery<{ id: string }>(tx, 'relation-visibility', `
    WITH eligible AS MATERIALIZED (
      SELECT a.assertion_id,a.language,a.operation,a.valid_from,a.valid_to,a.recorded_sequence,
        statement.uid,kind.name AS kind,source.to_node AS source_id,member.id AS original_subject,
        array_position($2::bigint[],a.context_id) AS layer,
        CASE WHEN $6::boolean THEN graph_assertion_target(member.id,a.assertion_id,($2::bigint[])[1],$3::timestamptz,$4::timestamptz)
             ELSE member.id END AS subject_id
      FROM unnest($1::bigint[]) member(id)
      CROSS JOIN LATERAL (
        SELECT id FROM edge WHERE to_node=member.id AND entity_id=(SELECT id FROM entity WHERE name='system.assertion-subject') OFFSET 0
      ) link
      CROSS JOIN LATERAL (
        SELECT assertion_id FROM assertion_vertex_subject WHERE subject_edge_id=link.id OFFSET 0
      ) attached
      CROSS JOIN LATERAL (
        SELECT * FROM assertion WHERE assertion_id=attached.assertion_id AND property='$exists' OFFSET 0
      ) a
      JOIN node statement ON statement.id=a.assertion_id
      CROSS JOIN LATERAL (
        SELECT to_node FROM edge WHERE from_node=a.assertion_id AND entity_id=(SELECT id FROM entity WHERE name='system.assertion-source') OFFSET 0
      ) source
      JOIN node original ON original.id=member.id
      JOIN entity kind ON kind.id=original.entity_id
      WHERE a.context_id=ANY($2::bigint[]) AND a.recorded_at<=$4::timestamptz
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_each_text($7::jsonb) fence
          WHERE a.context_id=fence.key::bigint AND a.recorded_sequence>fence.value::bigint
        )
    ), layers AS (
      SELECT eligible.*,min(layer) OVER (PARTITION BY subject_id,original_subject,source_id) AS nearest
      FROM eligible WHERE subject_id=ANY($5::bigint[])
    ), streams AS (
      SELECT DISTINCT ON (subject_id,original_subject,source_id) *
      FROM layers WHERE layer=nearest AND valid_from<=$3::timestamptz AND (valid_to IS NULL OR valid_to>$3::timestamptz)
      ORDER BY subject_id,original_subject,source_id,recorded_sequence DESC
    ), selected AS (
      SELECT DISTINCT ON (subject_id,language) subject_id,assertion_id,kind
      FROM streams WHERE operation='assert'
      ORDER BY subject_id,language,(uid=ANY($8::uuid[])) DESC,valid_from DESC,recorded_sequence DESC,uid::text COLLATE "C" DESC
    )
    SELECT DISTINCT subject_id::text AS id FROM selected WHERE EXISTS (${values.join(' UNION ALL ')})
  `, params);
  for (const row of active) visible.add(Number(row.id));
  return visible;
}

/** Relations are owned by their source page. Read their histories only while the other endpoint is visible. */
async function pageRelations(options: JournalSnapshot, page: number, members: readonly number[]): Promise<AssertionReadRequest[]> {
  const { tx, relations, snapshot } = options;
  if (relations.length === 0) return [];
  const { rows } = await journalQuery<{ id: string; kind: string; target: string; target_kind: string }>(tx, 'relations', `
    SELECT e.id::text, kind.name AS kind, target.id::text AS target, target_kind.name AS target_kind
    FROM unnest($1::bigint[]) member(id)
    JOIN edge e ON e.from_node=member.id
    JOIN entity kind ON kind.id=e.entity_id AND kind.name=ANY($2::text[])
    JOIN node target ON target.id=graph_edge_endpoint(e.id,e.to_node,'to',$3::bigint,$4::timestamptz,$5::timestamptz)
    JOIN entity target_kind ON target_kind.id=target.entity_id
    WHERE graph_edge_endpoint(e.id,e.from_node,'from',$3::bigint,$4::timestamptz,$5::timestamptz)=$6::bigint
      AND CASE WHEN target_kind.name='system.assertion' THEN ${activeExistenceSql('vertex', 'target', [], snapshot)}
               ELSE target_kind.name=ANY($7::text[]) END`,
  [members, relations.map(edge => edge.name), snapshot.contexts[0], snapshot.validAt, snapshot.recordedAt, page, options.vertexKinds]);
  const visible = await visibleRelationTargets(options, rows);
  const byKind = new Map<string, number[]>();
  for (const row of rows) {
    if (!visible.has(Number(row.target))) continue;
    const ids = byKind.get(row.kind) ?? [];
    ids.push(Number(row.id));
    byKind.set(row.kind, ids);
  }
  return relations.flatMap(edge => {
    const ids = byKind.get(edge.name);
    return ids === undefined ? [] : [{ sort: 'edge', kind: edge.name, subjectIds: ids, properties: ['$exists', ...edge.fields.map(field => field.name)] }];
  });
}

/**
 * The questions one run's own attempts opened (ALX-3472): a run's page names them beside the cause that stopped it, so the
 * person who can answer reads the agent's words there instead of a technical sentence. The link a run's attempt keeps is
 * its own edge (`system.agent-journal-question-attempt`), so this read never walks the whole question kind and never
 * borrows another run's question.
 */
export async function readRunQuestionsIn(executor: SqlExecutor, runId: string, question: QuestionProjection, contract?: GraphContract): Promise<RunQuestion[]> {
  const attempts = await readSubjectsByValueIn(executor, AGENT_JOURNAL_ATTEMPT, 'run_name', runId);
  if (attempts.length === 0) return [];
  const links = await edgeRowsIn(executor, AGENT_JOURNAL_QUESTION_ATTEMPT, 'to', attempts.map(attempt => attempt.id));
  if (links.length === 0) return [];
  const named = await readRecordsIn(executor, 'vertex', AGENT_JOURNAL_ATTEMPT, ['unit_name'], attempts.map(attempt => attempt.id));
  const unitOf = new Map(named.map(record => [record.id, typeof record.values['unit_name'] === 'string' ? record.values['unit_name'] : '']));
  const fields = ['$exists', question.text, ...(question.answer === undefined ? [] : [question.answer])];
  const records = await readRecordsIn(executor, 'vertex', question.kind, fields, [...new Set(links.map(link => link.from))], contract);
  const attemptOf = new Map(links.map(link => [link.from, link.to]));
  return records.flatMap((record): RunQuestion[] => {
    const text = record.values[question.text];
    if (record.values['$exists'] !== true || typeof text !== 'string' || text === '') return [];
    const written = question.answer === undefined ? undefined : record.values[question.answer];
    const attempt = attemptOf.get(record.id);
    return [{ kind: question.kind, uid: record.uid, text, answer: typeof written === 'string' && written !== '' ? written : null, unit: attempt === undefined ? '' : unitOf.get(attempt) ?? '' }];
  }).sort((left, right) => byCodePoint(left.uid, right.uid));
}

export async function readPageJournal(
  options: JournalSnapshot, page: number, kind: PublishedKind, requestedRun: string | null | undefined,
  languages: readonly (string | null)[],
) {
  const { tx, snapshot } = options;
  const members = await journalMembers(tx, [page], snapshot.projectMergedSubjects === true);
  const questions = await readQuestions(options, page, members, languages);
  const relations = await pageRelations(options, page, members);
  const historyRows = await loadAssertionsBatch(tx, [{
    sort: 'vertex', kind: kind.name, properties: ['$exists', ...kind.fields.map(field => field.name)],
    subjectIds: [page], originalSubjectIds: members, unprojectedProperties: kind.key,
  }, ...relations], snapshot);
  const history = historyRows.flat().filter(row => recordedInSnapshot(row, snapshot)).sort(compareSequence);
  const effective = history.filter(row => Date.parse(row.validFrom) <= Date.parse(snapshot.validAt));
  const { byOperation, fields } = await readAttempts(tx, effective, snapshot);
  const runs = new Map<string, number[]>();
  const facts = new Map<number, StoredAssertion[]>();
  const attemptInfo = new Map<number, { id: string; unit: string; number: number; dropped: number }>();
  for (const row of effective) {
    const id = byOperation.get(row.operationUid);
    if (id === undefined) continue;
    const held = fields.get(id);
    const exists = field(held, '$exists');
    const run = field(held, 'run_name')?.value;
    const unit = field(held, 'unit_name')?.value;
    const number = field(held, 'job_attempt')?.value;
    const dropped = field(held, 'dropped')?.value;
    if (exists?.value !== true || exists.subject.type !== 'vertex' || typeof run !== 'string' || run === '' ||
      typeof unit !== 'string' || typeof number !== 'number') continue;
    if (!attemptInfo.has(id)) attemptInfo.set(id, { id: exists.subject.uid, unit, number, dropped: typeof dropped === 'number' ? dropped : 0 });
    let changes = facts.get(id);
    if (changes === undefined) {
      changes = [];
      facts.set(id, changes);
    }
    changes.push(row);
    // Re-insert to keep run order by the last new fact rather than the start time or confirmation.
    const attempts = runs.get(run) ?? [];
    runs.delete(run);
    runs.set(run, attempts);
    if (changes.length === 1) attempts.push(id);
  }
  const availableRuns = [...runs.keys()].reverse();
  const selectedRun = requestedRun === undefined ? availableRuns[0] ?? null : requestedRun;
  const ids = selectedRun === null ? [] : runs.get(selectedRun) ?? [];
  const changes = ids.flatMap(id => facts.get(id)!);
  const previous = previousValues(history, new Set(changes.map(row => row.id)), snapshot);
  const entries = new Map<number, Awaited<ReturnType<typeof readEntries>>>();
  for (const entry of await readEntries(options, ids, languages)) {
    const held = entries.get(entry.attempt) ?? [];
    held.push(entry);
    entries.set(entry.attempt, held);
  }
  return {
    runs: availableRuns, selectedRun, questions,
    attempts: ids.map(id => ({
      ...attemptInfo.get(id)!, entries: entries.get(id) ?? [],
      changes: facts.get(id)!.map(row => ({
        id: row.id, field: row.property, language: row.language, operation: row.operation.toUpperCase(),
        relation: row.subject.type === 'edge' ? row.subject.kind : null,
        ...compactChange(previous.get(row.id), row),
      })),
    })),
  };
}
