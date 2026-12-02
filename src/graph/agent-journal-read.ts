/** The page journal is a projection of the entity's assertion history in the GraphQL transaction. */
import { withSpan } from '../obs/trace.js';
import type { SqlExecutor } from '../sql-driver.js';
import type { PublishedEdge, PublishedKind } from '../graphql/manifest.js';
import { loadAssertions, loadAssertionsBatch, type AssertionReadRequest, type AssertionSqlSelector, type StoredAssertion } from './assertion-read.js';
import {
  AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ENTRY,
  AGENT_JOURNAL_ENTRY_ASSERTION, AGENT_JOURNAL_ENTRY_ATTEMPT,
} from './agent-journal.js';

interface Snapshot extends AssertionSqlSelector {
  readonly validAt: string;
  readonly recordedAt: string;
  readonly contexts: readonly number[];
}

interface JournalSnapshot {
  readonly tx: SqlExecutor;
  readonly snapshot: Snapshot;
  readonly activeQuestionEdge: string;
  readonly file: { readonly kind: string; readonly blob: string; path(uid: string): Promise<string | null> } | undefined;
  readonly question: { readonly kind: string; readonly text: string; readonly answer?: string; readonly resolvedAt?: string } | undefined;
  readonly relations: readonly PublishedEdge[];
  isVisible(uid: string): Promise<boolean>;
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

function visibleHistory(row: StoredAssertion, snapshot: Snapshot): boolean {
  const through = cutoff(snapshot, row.context);
  return snapshot.contexts.includes(row.context) && (through === null || row.recordedSequence <= through) &&
    Date.parse(row.recordedAt) <= Date.parse(snapshot.recordedAt) && Date.parse(row.validFrom) <= Date.parse(snapshot.validAt);
}

async function journalQuery<Row extends Record<string, unknown>>(tx: SqlExecutor, scope: string, sql: string, params: readonly unknown[]) {
  return await withSpan(`graph.agent-journal.${scope}`, {}, () => tx.query<Row>(sql, params));
}

/** Start at the page and follow only merge memberships that can supply its assertions, including undone merges. */
async function pageMembers(tx: SqlExecutor, page: number, merged: boolean): Promise<number[]> {
  if (!merged) return [page];
  const { rows } = await journalQuery<{ id: string }>(tx, 'members', `
    WITH RECURSIVE members(id) AS (
      SELECT $1::bigint
      UNION
      SELECT sibling.to_node FROM members
      JOIN edge membership ON membership.to_node=members.id
        AND membership.entity_id=(SELECT id FROM entity WHERE name='system.merge-member')
      JOIN edge sibling ON sibling.from_node=membership.from_node AND sibling.entity_id=membership.entity_id
    )
    SELECT id::text FROM members`, [page]);
  return rows.map(row => Number(row.id));
}

function compact(row: StoredAssertion | undefined): string | null {
  if (row === undefined || row.operation === 'retract') return null;
  const value = typeof row.value === 'string' ? row.value : JSON.stringify(row.value);
  if (value === undefined) return null;
  if (value.length <= 240) return value;
  // Keep a complete code point at the cut and signal the omitted part of the value.
  const last = value.charCodeAt(239);
  const prefix = value.slice(0, last >= 0xD800 && last <= 0xDBFF ? 239 : 240);
  return prefix + '…';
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
  const streams = new Map<string, Map<number, StoredAssertion[]>>();
  const previous = new Map<string, StoredAssertion>();
  for (const row of rows) {
    const key = JSON.stringify([row.subject.type, row.subjectId, row.property, row.language, row.source]);
    const stream = streams.get(key) ?? new Map<number, StoredAssertion[]>();
    streams.set(key, stream);
    if (wanted.has(row.id)) {
      const at = Date.parse(row.validFrom);
      for (const layer of snapshot.contexts) {
        const preceding = lastValueAt(stream.get(layer) ?? [], at);
        if (preceding === undefined) continue;
        previous.set(row.id, preceding);
        break;
      }
    }
    const history = stream.get(row.context) ?? [];
    history.push(row);
    stream.set(row.context, history);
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

async function readEntries(options: JournalSnapshot, ids: readonly number[]) {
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
    file?.kind ?? null, file?.blob ?? null, snapshot.validAt, JSON.stringify(snapshot.contextRecordedThrough ?? {})]);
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
  const paths = new Map(await Promise.all(targets.map(async uid => [uid, await file?.path(uid)] as const)));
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

/** Relations are owned by their source page. Read their histories only while the other endpoint is visible. */
async function pageRelations(options: JournalSnapshot, page: number, members: readonly number[]): Promise<AssertionReadRequest[]> {
  const { tx, relations, snapshot } = options;
  if (relations.length === 0) return [];
  const { rows } = await journalQuery<{ id: string; kind: string; target: string }>(tx, 'relations', `
    SELECT e.id::text, kind.name AS kind, target.uid::text AS target
    FROM unnest($1::bigint[]) member(id)
    JOIN edge e ON e.from_node=member.id
    JOIN entity kind ON kind.id=e.entity_id AND kind.name=ANY($2::text[])
    JOIN node target ON target.id=graph_edge_endpoint(e.id,e.to_node,'to',$3::bigint,$4::timestamptz,$5::timestamptz)
    WHERE graph_edge_endpoint(e.id,e.from_node,'from',$3::bigint,$4::timestamptz,$5::timestamptz)=$6::bigint`,
  [members, relations.map(edge => edge.name), snapshot.contexts[0], snapshot.validAt, snapshot.recordedAt, page]);
  const targets = [...new Set(rows.map(row => row.target))];
  const visible = new Set((await Promise.all(targets.map(async uid => await options.isVisible(uid) ? uid : null))).filter(uid => uid !== null));
  const byKind = new Map<string, number[]>();
  for (const row of rows) {
    if (!visible.has(row.target)) continue;
    const ids = byKind.get(row.kind) ?? [];
    ids.push(Number(row.id));
    byKind.set(row.kind, ids);
  }
  return relations.flatMap(edge => {
    const ids = byKind.get(edge.name);
    return ids === undefined ? [] : [{ sort: 'edge', kind: edge.name, subjectIds: ids, properties: ['$exists', ...edge.fields.map(field => field.name)] }];
  });
}

export async function readPageJournal(
  options: JournalSnapshot, page: number, kind: PublishedKind, requestedRun: string | null | undefined,
  languages: readonly (string | null)[],
) {
  const { tx, snapshot } = options;
  const members = await pageMembers(tx, page, snapshot.projectMergedSubjects === true);
  const questions = await readQuestions(options, page, members, languages);
  const relations = await pageRelations(options, page, members);
  const historyRows = await loadAssertionsBatch(tx, [{
    sort: 'vertex', kind: kind.name, properties: ['$exists', ...kind.fields.map(field => field.name)],
    subjectIds: [page], originalSubjectIds: members, unprojectedProperties: kind.key,
  }, ...relations], snapshot);
  const history = historyRows.flat().filter(row => visibleHistory(row, snapshot)).sort(compareSequence);
  const { byOperation, fields } = await readAttempts(tx, history, snapshot);
  const runs = new Map<string, number[]>();
  const facts = new Map<number, StoredAssertion[]>();
  const attemptInfo = new Map<number, { id: string; unit: string; number: number; dropped: number }>();
  for (const row of history) {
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
  for (const entry of await readEntries(options, ids)) {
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
        before: compact(previous.get(row.id)), after: compact(row),
      })),
    })),
  };
}
