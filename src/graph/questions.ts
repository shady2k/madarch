/**
 * One projection of the loop's questions (ALX-3472; the review's first finding): a question is a vertex of the product's
 * question kind, the field its words stand in and the field a person's answer stands in are the product's own, and the
 * fact that an agent asked it is the edge its attempt keeps (`system.agent-journal-question-attempt`) — never the absence
 * of a file. The journal of a page, a run's page and the Problems listing each take their own slice of this projection,
 * so no surface decides by itself whether a question came from an agent.
 *
 * Every read here is bounded by what it is asked for: a page's questions are met through their `question-about` edges, a
 * run's through the attempt's own links, and the Problems listing reads the question kind in one statement and then the
 * attempts' links for the questions it holds. No read pages a kind with a count per page, and no read expands a whole
 * edge kind before a limit.
 */
import { withSpan } from '../obs/trace.js';
import type { SqlExecutor } from '../sql-driver.js';
import type { AssertionRecord } from './records.js';
import { readKindAssertions, readKindSubjectsByValues } from './records.js';
import { loadAssertions, type AssertionSqlSelector, type StoredAssertion } from './assertion-read.js';
import { edgeRowsIn, fillStateSelection, readRecordsIn, readSubjectsByValueIn } from './fill-state.js';
import { AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT } from './agent-journal.js';
import type { GraphContract } from './contract.js';
import type { QuestionProjection } from '../knowledge/question-projection.js';
import { byCodePoint } from '../model/order.js';

/** The attempt that asked a question: the run and the unit it names, as the journal records them. */
export interface AskScope {
  readonly run: string;
  readonly unit: string;
}

/** The entity a question asks about, as the wiki addresses it: kind and stable id, never a bare key. */
export interface QuestionTarget {
  readonly kind: string;
  readonly uid: string;
  readonly key: string;
  /** The entity's own name, or its key's words: never a uid. */
  readonly label: string;
}

/** One question as every surface reads it. */
export interface AskedQuestion {
  readonly kind: string;
  readonly uid: string;
  /** The words its producer wrote, exactly. */
  readonly text: string;
  /** The person's answer, once one stands; null while the question waits. */
  readonly answer: string | null;
  /** The run and unit whose agent attempt asked it; null for a question no agent asked. */
  readonly asked: AskScope | null;
}

/** One question the Problems listing shows: the agent's, unanswered, with the entity it is about. */
export interface WaitingQuestion extends AskedQuestion {
  readonly about: QuestionTarget | null;
}

/** What the Problems listing reads of the waiting questions: the rows it shows, the count it closes, and its bound. */
export interface WaitingQuestions {
  /** The agent's questions no person has answered yet, in uid order. */
  readonly open: readonly WaitingQuestion[];
  /** The agent's questions a person answered: rows that stand closed, so the rule counts them and the page lists none. */
  readonly closedRows: readonly WaitingQuestion[];
  /** Whether more questions wait than `open` holds. */
  readonly truncated: boolean;
}

/** The question of one page's journal: the words, the answer a person gave, and whether an agent asked it. */
export interface PageQuestion {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly response: string | null;
  readonly resolvedAt: string | null;
  /** The assertion the answer stands on: the journal names the person who wrote it. */
  readonly answerAssertion: StoredAssertion | undefined;
  readonly askedByAgent: boolean;
}

/**
 * The attempt that asked each of these questions, by the question's own node: one indexed read of the attempt edge at the
 * question end. A question no attempt names is one the loop wrote from a file or a person asked, and it is no agent's.
 */
async function askedBy(executor: SqlExecutor, questionIds: readonly number[]): Promise<Map<number, number>> {
  if (questionIds.length === 0) return new Map();
  const edges = await edgeRowsIn(executor, AGENT_JOURNAL_QUESTION_ATTEMPT, 'from', questionIds);
  return new Map(edges.map(edge => [edge.from, edge.to]));
}

/** The run and unit each attempt names, read once for the attempts a read met. */
async function askScopes(executor: SqlExecutor, attemptIds: readonly number[], contract?: GraphContract): Promise<Map<number, AskScope>> {
  const ids = [...new Set(attemptIds)];
  if (ids.length === 0) return new Map();
  const records = await readRecordsIn(executor, 'vertex', AGENT_JOURNAL_ATTEMPT, ['run_name', 'unit_name'], ids, contract);
  return new Map(records.flatMap((record): [number, AskScope][] => {
    const run = record.values['run_name'];
    const unit = record.values['unit_name'];
    if (typeof run !== 'string' || run === '' || typeof unit !== 'string' || unit === '') return [];
    return [[record.id, { run, unit }]];
  }));
}

/** The fields a question's own words and answer stand in, as the product binds them. */
function questionFields(question: QuestionProjection): string[] {
  return ['$exists', question.text, ...(question.answer === undefined ? [] : [question.answer])];
}

/** What one read of question records states: its words and the person's answer, by the question's node. */
interface QuestionValues {
  readonly id: number;
  readonly uid: string;
  readonly text: string;
  readonly answer: string | null;
}

function valuesOf(record: { readonly id: number; readonly uid: string; readonly values: Record<string, unknown> }, question: QuestionProjection): QuestionValues | undefined {
  if (record.values['$exists'] !== true) return undefined;
  const text = record.values[question.text];
  if (typeof text !== 'string' || text.trim() === '') return undefined;
  const written = question.answer === undefined ? undefined : record.values[question.answer];
  return { id: record.id, uid: record.uid, text, answer: typeof written === 'string' && written.trim() !== '' ? written : null };
}

/** Every question kind's record read once, for the listing's own slice: one statement, never a page with a count. */
async function allQuestions(executor: SqlExecutor, question: QuestionProjection, contract?: GraphContract): Promise<QuestionValues[]> {
  const records: readonly AssertionRecord[] = await readKindAssertions(executor, 'vertex', question.kind, questionFields(question), {
    ...fillStateSelection, ...(contract === undefined ? {} : { contract }),
  });
  return records.flatMap(record => valuesOf(record, question) ?? []);
}

/**
 * The entity each question asks about, met through the question end of the product's `about` edge and read for its own
 * endpoint alone: the edge kind is never walked whole, and a question whose endpoint cannot be opened names none.
 */
async function targetsOf(executor: SqlExecutor, questionIds: readonly number[], question: QuestionProjection): Promise<Map<number, QuestionTarget>> {
  const targets = new Map<number, QuestionTarget>();
  if (question.about === undefined || questionIds.length === 0) return targets;
  const edges = await edgeRowsIn(executor, question.about, 'from', questionIds);
  if (edges.length === 0) return targets;
  const endpoints = [...new Set(edges.map(edge => edge.to))];
  const { rows } = await withSpan('graph.questions.targets', {}, () => executor.query<{ id: string; uid: string; kind: string; key: Record<string, unknown> }>(`
    SELECT n.id::text AS id, n.uid::text AS uid, k.name AS kind, n.key
    FROM node n JOIN entity k ON k.id=n.entity_id
    WHERE n.id=ANY($1::bigint[])`, [endpoints]));
  const byId = new Map(rows.map(row => [Number(row.id), row]));
  for (const edge of edges) {
    if (targets.has(edge.from)) continue;
    const row = byId.get(edge.to);
    if (row === undefined) continue;
    const words = Object.values(row.key).filter((value): value is string => typeof value === 'string' && value !== '');
    targets.set(edge.from, { kind: row.kind, uid: row.uid, key: words.length === 0 ? row.kind : words.join('/'), label: words.length === 0 ? row.kind : words.join(' ') });
  }
  return targets;
}

/**
 * The agent's own questions, as the Problems listing reads them (ALX-3472): every question of the product's kind read
 * once, its ownership the attempt edge, its waiting state the answer field. The rows the page lists carry the entity they
 * ask about; the ones a person already answered are counted and never addressed.
 */
export async function readWaitingQuestions(executor: SqlExecutor, question: QuestionProjection, options: { readonly contract?: GraphContract; readonly limit: number }): Promise<WaitingQuestions> {
  const questions = await allQuestions(executor, question, options.contract);
  const asked = await askedBy(executor, questions.map(entry => entry.id));
  const agent = questions.filter(entry => asked.has(entry.id)).sort((left, right) => byCodePoint(left.uid, right.uid));
  const open = agent.filter(entry => entry.answer === null);
  const shown = open.slice(0, options.limit);
  const targets = await targetsOf(executor, shown.map(entry => entry.id), question);
  const scopes = await askScopes(executor, shown.flatMap(entry => {
    const attempt = asked.get(entry.id);
    return attempt === undefined ? [] : [attempt];
  }), options.contract);
  const attemptOf = new Map(shown.flatMap(entry => {
    const attempt = asked.get(entry.id);
    return attempt === undefined ? [] : [[entry.id, attempt] as const];
  }));
  const answered = agent.filter(entry => entry.answer !== null);
  return {
    open: shown.map(entry => ({
      kind: question.kind, uid: entry.uid, text: entry.text, answer: entry.answer,
      asked: scopes.get(attemptOf.get(entry.id) ?? -1) ?? null,
      about: targets.get(entry.id) ?? null,
    })),
    // A closed row names no entity: the page lists none of them, and the count it needs costs no address.
    closedRows: answered.map(entry => ({ kind: question.kind, uid: entry.uid, text: entry.text, answer: entry.answer, asked: null, about: null })),
    truncated: open.length > shown.length,
  };
}

/**
 * The questions one run's own agent attempts opened: the attempts whose `run_name` is this run, their own links to the
 * questions they asked, and those questions' records. A run never borrows another run's question, and the read costs the
 * run's own attempts.
 */
export async function readRunQuestions(executor: SqlExecutor, runId: string, question: QuestionProjection, contract?: GraphContract): Promise<(AskedQuestion & { readonly unit: string; readonly generation: number })[]> {
  const attempts = await readSubjectsByValueIn(executor, AGENT_JOURNAL_ATTEMPT, 'run_name', runId);
  if (attempts.length === 0) return [];
  const links = await edgeRowsIn(executor, AGENT_JOURNAL_QUESTION_ATTEMPT, 'to', attempts.map(attempt => attempt.id));
  if (links.length === 0) return [];
  const attemptsById = new Map((await readRecordsIn(executor, 'vertex', AGENT_JOURNAL_ATTEMPT, ['run_name', 'unit_name', 'unit_generation'], [...new Set(links.map(link => link.to))], contract)).map(attempt => [attempt.id, attempt]));
  const records = await readRecordsIn(executor, 'vertex', question.kind, questionFields(question), [...new Set(links.map(link => link.from))], contract);
  const attemptOf = new Map(links.map(link => [link.from, link.to]));
  return records.flatMap((record): (AskedQuestion & { readonly unit: string; readonly generation: number })[] => {
    const values = valuesOf(record, question);
    const attempt = attemptsById.get(attemptOf.get(record.id)!);
    const unit = attempt?.values['unit_name'];
    const run = attempt?.values['run_name'];
    const generation = attempt?.values['unit_generation'];
    if (values === undefined || typeof unit !== 'string' || typeof run !== 'string' || typeof generation !== 'number') return [];
    return [{ kind: question.kind, uid: values.uid, text: values.text, answer: values.answer, asked: { run, unit }, unit, generation }];
  }).sort((left, right) => byCodePoint(left.uid, right.uid));
}

/**
 * The questions the attempts of ONE unit generation opened, whatever run those attempts belong to (ALX-3959): a run that
 * inherited a producer's generation shows the question that generation asked, and that question belongs to an earlier
 * run. The attempts are met at the generation's own unit name — an indexed lookup — and kept by the generation the card
 * names, so the read costs that unit's attempts and never a walk of the run or of the kind.
 */

/** Read all explicitly referenced generations with one indexed lookup and one question read. */
export async function readGenerationsQuestions(executor: SqlExecutor, pairs: readonly { unitId: string; generation: number }[], question: QuestionProjection, contract?: GraphContract): Promise<Map<string, AskedQuestion[]>> {
  const key = (unit: string, generation: number) => JSON.stringify([unit, generation]);
  const wanted = new Set(pairs.map(pair => key(pair.unitId, pair.generation)));
  const result = new Map<string, AskedQuestion[]>();
  const subjects = await readKindSubjectsByValues(executor, AGENT_JOURNAL_ATTEMPT, 'unit_name', [...new Set(pairs.map(pair => pair.unitId))]);
  if (subjects.length === 0) return result;
  const attempts = await readRecordsIn(executor, 'vertex', AGENT_JOURNAL_ATTEMPT, ['unit_name', 'unit_generation'], subjects.map(subject => subject.id), contract);
  const byAttempt = new Map(attempts.flatMap(attempt => {
    const unit = attempt.values['unit_name'];
    const generation = attempt.values['unit_generation'];
    if (typeof unit !== 'string' || typeof generation !== 'number') return [];
    const id = key(unit, generation);
    return wanted.has(id) ? [[attempt.id, id] as const] : [];
  }));
  if (byAttempt.size === 0) return result;
  const links = await edgeRowsIn(executor, AGENT_JOURNAL_QUESTION_ATTEMPT, 'to', [...byAttempt.keys()]);
  if (links.length === 0) return result;
  const records = await readRecordsIn(executor, 'vertex', question.kind, questionFields(question), [...new Set(links.map(link => link.from))], contract);
  const byQuestion = new Map(records.flatMap(record => {
    const values = valuesOf(record, question);
    return values === undefined ? [] : [[record.id, { kind: question.kind, uid: values.uid, text: values.text, answer: values.answer, asked: null } satisfies AskedQuestion] as const];
  }));
  for (const link of links) {
    const id = byAttempt.get(link.to);
    const value = byQuestion.get(link.from);
    if (id === undefined || value === undefined) continue;
    const held = result.get(id) ?? [];
    if (!held.some(item => item.uid === value.uid)) held.push(value);
    result.set(id, held);
  }
  for (const values of result.values()) values.sort((a, b) => byCodePoint(a.uid, b.uid));
  return result;
}

/**
 * The questions one page's journal shows: the questions whose `about` edge names the page or one of its merge members,
 * read at the journal's own moment. Each row says whether an agent asked it, so the page labels the agent's words as the
 * agent's on the same fact the run's page and the Problems listing use.
 */
/** The question kind and every field a page's journal reads of it, including the edge that names the page. */
export interface PageQuestionRead {
  readonly kind: string;
  readonly text: string;
  readonly answer?: string;
  readonly resolvedAt?: string;
  readonly about: string;
}

export async function readPageQuestions(executor: SqlExecutor, options: {
  readonly question: PageQuestionRead;
  readonly snapshot: { readonly contexts: readonly number[]; readonly validAt: string; readonly recordedAt: string; readonly contextRecordedThrough?: Readonly<Record<number, string | null>>; readonly projectMergedSubjects?: boolean };
  readonly page: number;
  readonly members: readonly number[];
  readonly languages: readonly (string | null)[];
  /** The SQL predicate that keeps a question edge the page still shows (the journal's own active-edge rule). */
  readonly activeEdge: string;
}): Promise<PageQuestion[]> {
  const { question, snapshot } = options;
  const { rows } = await withSpan('graph.questions.page', {}, () => executor.query<{ id: string; uid: string }>(`
    SELECT DISTINCT q.id::text, q.uid::text
    FROM unnest($1::bigint[]) member(id)
    JOIN edge e ON e.to_node=member.id AND e.entity_id=(SELECT id FROM entity WHERE name=$6)
    JOIN node q ON q.id=e.from_node AND q.entity_id=(SELECT id FROM entity WHERE name=$7)
    WHERE graph_edge_endpoint(e.id,e.to_node,'to',$2::bigint,$3::timestamptz,$4::timestamptz)=$5::bigint
      AND ${options.activeEdge}
    ORDER BY q.uid::text`,
  [options.members, snapshot.contexts[0], snapshot.validAt, snapshot.recordedAt, options.page, question.about, question.kind]));
  if (rows.length === 0) return [];
  const names = ['$exists', question.text, question.answer, question.resolvedAt].filter((name): name is string => name !== undefined);
  const selector: AssertionSqlSelector = { ...snapshot, projectMergedSubjects: false, currentValues: true };
  const held = await loadAssertions(executor, 'vertex', question.kind, names, rows.map(row => Number(row.id)), selector);
  const asked = await askedBy(executor, rows.map(row => Number(row.id)));
  const bySubject = new Map<number, StoredAssertion[]>();
  for (const row of held) {
    const list = bySubject.get(row.subjectId) ?? [];
    list.push(row);
    bySubject.set(row.subjectId, list);
  }
  return rows.flatMap((row): PageQuestion[] => {
    const fields = bySubject.get(Number(row.id)) ?? [];
    const field = (name: string | undefined): StoredAssertion | undefined => name === undefined ? undefined
      : options.languages.map(language => fields.find(entry => entry.property === name && entry.language === language)).find(entry => entry !== undefined);
    const exists = field('$exists');
    const text = field(question.text)?.value;
    if (exists?.value !== true || typeof text !== 'string') return [];
    const answer = field(question.answer);
    const answered = typeof answer?.value === 'string' && answer.value !== '';
    return [{
      id: row.uid, kind: question.kind, text,
      response: answered ? answer!.value as string : null,
      resolvedAt: answered ? (field(question.resolvedAt)?.value as string | undefined) ?? null : null,
      answerAssertion: answered ? answer : undefined,
      askedByAgent: asked.has(Number(row.id)),
    }];
  });
}
