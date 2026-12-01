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
import type { SqlExecutor } from '../sql-driver.js';
import type { GraphContract } from './contract.js';
import { keyUid } from './uid.js';
import { publishGraphDrafts, type GraphDrafts, type WriteCapability } from './write.js';

export const AGENT_JOURNAL_ATTEMPT = 'system.agent-journal-attempt';
export const AGENT_JOURNAL_ENTRY = 'system.agent-journal-entry';
export const AGENT_JOURNAL_ATTEMPT_UNIT = 'system.agent-journal-attempt-unit';
/** From the operation to the attempt that wrote it: an operation is written by one attempt and no other. */
export const AGENT_JOURNAL_ATTEMPT_OPERATION = 'system.agent-journal-operation-attempt';
export const AGENT_JOURNAL_ENTRY_ATTEMPT = 'system.agent-journal-entry-attempt';
export const AGENT_JOURNAL_ENTRY_ASSERTION = 'system.agent-journal-entry-assertion';

/**
 * What the host's own bookkeeping grant holds for the journal: the two protected kinds and every relation they state.
 * The writer checks an edge's kind as well as its vertices' fields, so a link left out here is a journal that silently
 * stops at the first entry.
 */
export const AGENT_JOURNAL_PERMISSIONS = [AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ENTRY, AGENT_JOURNAL_ATTEMPT_UNIT,
  AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_ENTRY_ASSERTION]
  .map(kind => ({ kind, properties: ['*'], assert: true, retractOwn: true }));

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
  readonly runUid?: string;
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
    unit_generation: attempt.unitGeneration, job: attempt.job, job_attempt: attempt.jobAttempt, dropped: scope.dropped ?? 0,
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
  draft.entries.forEach((entry, position) => {
    const from = { kind: AGENT_JOURNAL_ENTRY, uid: agentJournalEntryUid(attemptUid, position), key: {} };
    vertices.push({ ...from, ...source, values: agentJournalEntryValues(entry, position) });
    edges.push({ kind: AGENT_JOURNAL_ENTRY_ATTEMPT, from, to: { kind: AGENT_JOURNAL_ATTEMPT, uid: attemptUid, key: {} }, ...source });
    if (entry.assertionUid !== undefined) edges.push({ kind: AGENT_JOURNAL_ENTRY_ASSERTION, from, to: { kind: 'system.assertion', uid: entry.assertionUid, key: {} }, ...source });
  });
  if (vertices.length === 0) return;
  await publishGraphDrafts(tx, contract, { vertices, edges, removals: [] }, binding.context);
}
