/**
 * Admission of one claimed agent attempt's normalized journal through the graph's one writer (madarch-47vw.1,
 * decision 0039). The attempt is a protected system vertex keyed by the claim's own identity — the unit generation it
 * runs and the queue's `job.id`/`attempt` pair, never a clock — and every record it accepted is an entry of that
 * attempt, ordered by the position the collector accepted it at.
 *
 * A record carries only what the host itself established: a static plan category, a host-confirmed tool name, a state,
 * and — for a reading card — an edge to the assertion of the file fact the read snapshot holds. Nothing here holds an
 * ACP title, an argument, a result, a path, an error message or a hidden thought: those are the agent's words, and the
 * long-lived graph is no place for them (the contract's rule 4).
 */
import { createHash } from 'node:crypto';
import type { SqlExecutor } from '../sql-driver.js';
import { endpointKindNames, type EntityRefDraft, type GraphContract } from './contract.js';
import { keyUid, newUid } from './uid.js';
import { readKindsAssertions } from './records.js';
import { SYSTEM_QUESTION } from './system-contract.js';
import { withSpan } from '../obs/trace.js';
import { referencesOf } from './plugin-turns.js';
import { bindWriteCapability, bootstrapWriteIdentity, publishGraphDrafts, type GraphDrafts, type WriteCapability } from './write.js';
// The journal's vocabulary is data of the contract layer (madarch-56a80): a module that reads a kind name or the
// question text must not pull this writer, and through it the store and the planner, into its own initialization.
import {
  AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ATTEMPT_UNIT, AGENT_JOURNAL_ENTRY,
  AGENT_JOURNAL_ENTRY_ASSERTION, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT,
  AGENT_QUESTION_TEXT, type AgentQuestionReason,
} from './agent-journal-contract.js';

export {
  AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ATTEMPT_UNIT, AGENT_JOURNAL_ENTRY,
  AGENT_JOURNAL_ENTRY_ASSERTION, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_QUESTION_ATTEMPT,
  AGENT_QUESTION_TEXT, type AgentQuestionReason,
};

export interface AgentQuestionScope {
  readonly kind: string;
  readonly agentId: string;
  readonly textField: string;
  /** The host checks the complete graph identity against the unit's scope. */
  allows(target: EntityRefDraft, matchingKeys: readonly EntityRefDraft[], previouslyOpened: boolean): boolean;
}

export function installsAgentQuestions(contract: GraphContract, targetKind: string, textField: string): boolean {
  const question = contract.vertex.find(kind => kind.name === SYSTEM_QUESTION);
  return question?.fields.some(field => field.name === textField && field.type === 'text') === true &&
    contract.edge.some(edge => edge.name === 'question-about' && edge.from.includes(SYSTEM_QUESTION) && endpointKindNames(edge.to, contract.vertex).includes(targetKind));
}

/** The kinds of record one attempt keeps: a step of its last plan, and a call the host confirmed. */
export type AgentJournalEntryKind = 'plan-step' | 'tool-call';
/** Where a record stands: a plan step, or a call the host answered. */
export type AgentJournalEntryState = 'pending' | 'in_progress' | 'completed' | 'failed';

/** What one attempt is: the generation of the unit it runs, and the claim it holds (the queue's job and attempt). */
export interface AgentJournalAttemptKey {
  readonly unitGeneration: number;
  readonly job: string;
  readonly jobAttempt: number;
}

/** Where the attempt stands: the unit and run it was admitted for, by name, as the graph names them. */
export interface AgentJournalAttemptScope {
  readonly unitUid: string;
  readonly unitName: string;
  readonly runName?: string;
  /** How many records the budget left out of this attempt's journal; stated, so a reader is never shown less silently. */
  readonly dropped?: number;
}

/** One normalized record of an attempt, as the collector accepted it. */
export interface AgentJournalEntry {
  readonly kind: AgentJournalEntryKind;
  readonly state?: AgentJournalEntryState;
  /** The host-confirmed name of the tool the agent called; never the agent's own title for it. */
  readonly tool?: string;
  /** A static category of the engine's plan, or the words that say no description was shown. */
  readonly label?: string;
  /** The immutable assertion of the file fact the card is about, resolved by the host from its own snapshot. */
  readonly assertionUid?: string;
}

export function agentJournalAttemptUid(attempt: AgentJournalAttemptKey): string {
  return keyUid(AGENT_JOURNAL_ATTEMPT, [String(attempt.unitGeneration), attempt.job, String(attempt.jobAttempt)]);
}

/** One record's identity inside its attempt: the position the collector accepted it at. */
export function agentJournalEntryUid(attemptUid: string, position: number): string {
  return keyUid(AGENT_JOURNAL_ENTRY, [attemptUid, String(position)]);
}

export function agentJournalAttemptValues(attempt: AgentJournalAttemptKey, scope: AgentJournalAttemptScope): Record<string, unknown> {
  return {
    unit_name: scope.unitName, ...(scope.runName === undefined ? {} : { run_name: scope.runName }),
    unit_generation: attempt.unitGeneration, job: attempt.job, job_attempt: attempt.jobAttempt, ...(scope.dropped === undefined ? {} : { dropped: scope.dropped }),
  };
}

export function agentJournalEntryValues(entry: AgentJournalEntry, position: number): Record<string, unknown> {
  return {
    position, kind: entry.kind, state: entry.state ?? null, tool: entry.tool ?? null, label: entry.label ?? null,
  };
}

/** Everything the attempt's own admission states: the attempt, its unit, and — when the caller has one — its operation. */
export interface AgentJournalAttemptDraft {
  readonly attempt: AgentJournalAttemptKey;
  readonly scope: AgentJournalAttemptScope;
  /** The operation an attempt's first fact write created, when the caller admits one in this same transaction. */
  readonly operationUid?: string;
}

function draftSource(binding: WriteCapability) {
  return { producer: binding.sourceUid, producerVersion: binding.contractVersion ?? 'system' };
}

/**
 * The attempt of the transaction: its vertex, its link to the unit it runs, and the link of the operation that wrote
 * the facts this attempt produced. Publishing it twice states the same values, so a retried write of one attempt is one
 * attempt — and a retry is a new claim, so it is a new attempt of the same generation.
 */
export async function publishAgentJournalAttempt(
  tx: SqlExecutor, contract: GraphContract, binding: WriteCapability, draft: AgentJournalAttemptDraft,
): Promise<string> {
  const source = draftSource(binding);
  const uid = agentJournalAttemptUid(draft.attempt);
  const from = { kind: AGENT_JOURNAL_ATTEMPT, uid, key: {} };
  const drafts: GraphDrafts = {
    vertices: [{ ...from, ...source, values: agentJournalAttemptValues(draft.attempt, draft.scope) }],
    edges: [{ kind: AGENT_JOURNAL_ATTEMPT_UNIT, from, to: { kind: 'system.unit', uid: draft.scope.unitUid, key: {} }, ...source },
      ...(draft.operationUid === undefined ? [] : [{ kind: AGENT_JOURNAL_ATTEMPT_OPERATION, from: { kind: 'system.operation', uid: draft.operationUid, key: {} }, to: from, ...source }])],
    removals: [],
  };
  await publishGraphDrafts(tx, contract, drafts, binding.context);
  return uid;
}

/** One attempt's records, appended in the order the collector accepted them. */
export interface AgentJournalDraft extends AgentJournalAttemptDraft {
  readonly entries: readonly AgentJournalEntry[];
}

export async function publishAgentJournal(
  tx: SqlExecutor, contract: GraphContract, binding: WriteCapability, draft: AgentJournalDraft,
): Promise<void> {
  const source = draftSource(binding);
  const attemptUid = await publishAgentJournalAttempt(tx, contract, binding, draft);
  const vertices: GraphDrafts['vertices'][number][] = [];
  const edges: NonNullable<GraphDrafts['edges']>[number][] = [];
  const assertionUids = [...new Set(draft.entries.flatMap(entry => entry.assertionUid === undefined ? [] : [entry.assertionUid]))];
  const retainedAssertions = new Set(assertionUids.length === 0 ? [] : (await withSpan('graph.agent-journal.read-assertions', {}, () =>
    tx.query<{ uid: string }>(`SELECT n.uid::text AS uid FROM node n JOIN assertion a ON a.assertion_id=n.id
      WHERE n.uid=ANY($1::uuid[])`, [assertionUids]))).rows.map(row => row.uid));
  draft.entries.forEach((entry, position) => {
    const from = { kind: AGENT_JOURNAL_ENTRY, uid: agentJournalEntryUid(attemptUid, position), key: {} };
    vertices.push({ ...from, ...source, values: agentJournalEntryValues(entry, position) });
    edges.push({ kind: AGENT_JOURNAL_ENTRY_ATTEMPT, from, to: { kind: AGENT_JOURNAL_ATTEMPT, uid: attemptUid, key: {} }, ...source });
    if (entry.assertionUid !== undefined && retainedAssertions.has(entry.assertionUid)) edges.push({ kind: AGENT_JOURNAL_ENTRY_ASSERTION, from, to: { kind: 'system.assertion', uid: entry.assertionUid, key: {} }, ...source });
  });
  if (vertices.length === 0) return;
  await publishGraphDrafts(tx, contract, { vertices, edges, removals: [] }, binding.context);
}

type LegacyQuestion = { readonly targetUid: string; readonly reason: AgentQuestionReason; readonly scope: AgentQuestionScope };
type TextQuestion = { readonly targetUid: string; readonly text: string; readonly scope: AgentQuestionScope };
export type TextQuestionResult = { readonly uid: string; readonly status: 'opened' | 'exists' } | { readonly status: 'quota' | 'invalid' };

function normalizedQuestion(text: string): string | undefined {
  const words: string[] = [];
  let word = '';
  for (const character of text.normalize('NFC')) {
    if (character.trim() === '' || character === '\u0085') {
      if (word !== '') words.push(word);
      word = '';
      continue;
    }
    const point = character.codePointAt(0)!;
    if (point < 32 || (point >= 127 && point <= 159) || (point >= 0xd800 && point <= 0xdfff)) return undefined;
    word += character;
  }
  if (word !== '') words.push(word);
  return words.length === 0 ? undefined : words.join(' ');
}

function attemptQuestionQuotaReached(tx: SqlExecutor, attemptUid: string, context: number): Promise<boolean> {
  return withSpan('graph.agent-question.quota', {}, async () => {
    const count = await tx.query(`
      SELECT e.id FROM edge e JOIN entity kind ON kind.id=e.entity_id JOIN node attempt ON attempt.id=e.to_node
      WHERE attempt.uid=$1::uuid AND e.context_id=$2 AND kind.name=$3 LIMIT 10`,
    [attemptUid, context, AGENT_JOURNAL_QUESTION_ATTEMPT]);
    return count.rows.length === 10;
  });
}

/** Admit one question while the caller holds the graph lock. The published question has the configured agent as its author. */
export function publishAgentQuestion(
  tx: SqlExecutor, contract: GraphContract, binding: WriteCapability, draft: AgentJournalAttemptDraft,
  question: LegacyQuestion,
): Promise<string | undefined>;
export function publishAgentQuestion(
  tx: SqlExecutor, contract: GraphContract, binding: WriteCapability, draft: AgentJournalAttemptDraft,
  question: TextQuestion,
): Promise<TextQuestionResult | undefined>;
export async function publishAgentQuestion(
  tx: SqlExecutor, contract: GraphContract, binding: WriteCapability, draft: AgentJournalAttemptDraft,
  question: LegacyQuestion | TextQuestion,
): Promise<string | TextQuestionResult | undefined> {
  const { targetUid, scope } = question;
  const freeText = 'text' in question;
  const display = freeText ? question.text.trim() : AGENT_QUESTION_TEXT[question.reason];
  const normalized = freeText ? normalizedQuestion(display) : undefined;
  if (freeText && (normalized === undefined || Buffer.byteLength(display) > 1024)) return { status: 'invalid' };
  if (!installsAgentQuestions(contract, scope.kind, scope.textField)) return undefined;
  // Read by the requested UID, reject retired or merged-away identities, then resolve parent roles for the full key.
  const selector = { contract, contexts: [binding.context], currentValues: true, currentStatement: true };
  const [targets] = await readKindsAssertions(tx, [{ sort: 'vertex', kind: scope.kind, fields: [], subjectUids: [targetUid] }], selector);
  const target = targets!.find(row => row.uid === targetUid);
  if (target === undefined) return undefined;
  const [matches] = freeText ? [[target]] : await readKindsAssertions(tx, [{ sort: 'vertex', kind: scope.kind, fields: [], subjectKeys: [target.key] }], selector);
  const references = await referencesOf(tx, contract, scope.kind, matches!.map(row => row.id), {}, { scoped: true });
  const ref = references.get(target.id);
  if (ref === undefined) return undefined;

  const uid = freeText
    ? keyUid('agent-text-question', [binding.productUid, targetUid, createHash('sha256').update(normalized!).digest('hex')])
    : keyUid('agent-open-question', [draft.scope.unitUid, targetUid, question.reason]);
  const existing = await withSpan('graph.agent-question.identity', {}, () => tx.query(`
    SELECT 1 FROM node n JOIN entity kind ON kind.id=n.entity_id WHERE n.uid=$1::uuid AND n.context_id=$2 AND kind.name=$3`,
    [uid, binding.context, SYSTEM_QUESTION]));
  const previouslyOpened = existing.rows.length > 0;
  if (!scope.allows(ref, [...references.values()], previouslyOpened)) return undefined;
  if (previouslyOpened) return freeText ? { status: 'exists', uid } : uid;
  if (freeText && await attemptQuestionQuotaReached(tx, agentJournalAttemptUid(draft.attempt), binding.context)) {
    return { status: 'quota' };
  }

  const attemptUid = await publishAgentJournalAttempt(tx, contract, binding, draft);
  const authorUid = keyUid('fill-agent', [binding.productUid, scope.agentId]);
  const operationUid = newUid();
  await bootstrapWriteIdentity(tx, 'system.operation', operationUid, binding.productUid, binding.context);
  const source = { producer: binding.sourceUid, producerVersion: binding.contractVersion };
  const operation = { kind: 'system.operation', uid: operationUid, key: {} };
  const author = { kind: 'agent', uid: authorUid, key: {} };
  bindWriteCapability(tx, { ...binding, operationUid, permissions: [
    { kind: 'agent', properties: ['*'], assert: true, retractOwn: false },
    { kind: 'system.operation', properties: ['$exists'], assert: true, retractOwn: false },
    { kind: 'system.operation-author', properties: ['$exists'], assert: true, retractOwn: false },
    { kind: 'system.operation-unit', properties: ['$exists'], assert: true, retractOwn: false },
  ] });
  await publishGraphDrafts(tx, contract, {
    vertices: [
      { ...author, ...source, values: { installation: authorUid, scope: binding.productUid, label: scope.agentId } },
      { ...operation, ...source, values: {} },
    ],
    edges: [
      { kind: 'system.operation-author', from: operation, to: author, ...source },
      { kind: 'system.operation-unit', from: operation, to: { kind: 'system.unit', uid: draft.scope.unitUid, key: {} }, ...source },
    ],
    removals: [],
  }, binding.context);

  bindWriteCapability(tx, { ...binding, operationUid, sourceUid: authorUid, principalUid: authorUid, permissions: [
    { kind: SYSTEM_QUESTION, properties: ['$exists', scope.textField], assert: true, retractOwn: false },
    { kind: 'question-about', properties: ['$exists'], assert: true, retractOwn: false },
    { kind: AGENT_JOURNAL_QUESTION_ATTEMPT, properties: ['$exists'], assert: true, retractOwn: false },
  ] });
  const from = { kind: SYSTEM_QUESTION, uid, key: {} };
  const agent = { ...source, producer: authorUid };
  await publishGraphDrafts(tx, contract, {
    vertices: [{ ...from, ...agent, values: { [scope.textField]: display } }],
    edges: [
      { kind: 'question-about', from, to: { ...ref, uid: targetUid }, ...agent },
      { kind: AGENT_JOURNAL_QUESTION_ATTEMPT, from, to: { kind: AGENT_JOURNAL_ATTEMPT, uid: attemptUid, key: {} }, ...agent },
    ],
    removals: [],
  }, binding.context);
  return freeText ? { status: 'opened', uid } : uid;
}
