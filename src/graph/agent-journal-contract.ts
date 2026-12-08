/**
 * The journal's own vocabulary, as data (madarch-56a80): the protected kinds an attempt's journal states, the words a
 * question in it is asked with, and the grant the host's own bookkeeping holds for them.
 *
 * The data stands in a module of its own, on the contract layer beside `contract.ts` and `system-contract.ts`, because
 * a module that reads it at import time would otherwise pull the journal's writer — and through it the whole graph
 * store and the fill's planner — into its own initialization. A module that reads a kind name or the question text is
 * asking what the graph calls a thing, not asking the store anything, so nothing here imports another module: this
 * module is a leaf of the import graph and can never stand in a cycle (the architecture's `import-cycles` rule,
 * `.architecture/import-cycles.json`).
 *
 * What stays in `agent-journal.ts` is the writing: the attempt's vertices, its entries and the question's admission,
 * admitted through the graph's one writer.
 */

/** The protocol kinds one attempt's journal states: the attempt, an entry and the relations between them. */
export const AGENT_JOURNAL_ATTEMPT = 'system.agent-journal-attempt';
export const AGENT_JOURNAL_ENTRY = 'system.agent-journal-entry';
export const AGENT_JOURNAL_ATTEMPT_UNIT = 'system.agent-journal-attempt-unit';
/** From the operation to the attempt that wrote it: an operation is written by one attempt and no other. */
export const AGENT_JOURNAL_ATTEMPT_OPERATION = 'system.agent-journal-operation-attempt';
export const AGENT_JOURNAL_ENTRY_ATTEMPT = 'system.agent-journal-entry-attempt';
export const AGENT_JOURNAL_ENTRY_ASSERTION = 'system.agent-journal-entry-assertion';

export const AGENT_JOURNAL_QUESTION_ATTEMPT = 'system.agent-journal-question-attempt';

/** The words a question is asked with, by the reason the agent gave it. */
export const AGENT_QUESTION_TEXT = {
  confirm_fact: 'Can you confirm the fact about this entity?',
  clarify_scope: 'Can you clarify the scope of this entity?',
} as const;

/** The reasons a question may be opened for: exactly the keys of its vocabulary. */
export type AgentQuestionReason = keyof typeof AGENT_QUESTION_TEXT;

/**
 * What the host's own bookkeeping grant holds for the journal: the two protected kinds and every relation they state.
 * The writer checks an edge's kind as well as its vertices' fields, so a link left out here is a journal that silently
 * stops at the first entry.
 */
export const AGENT_JOURNAL_PERMISSIONS = [AGENT_JOURNAL_ATTEMPT, AGENT_JOURNAL_ENTRY, AGENT_JOURNAL_ATTEMPT_UNIT,
  AGENT_JOURNAL_ATTEMPT_OPERATION, AGENT_JOURNAL_ENTRY_ATTEMPT, AGENT_JOURNAL_ENTRY_ASSERTION]
  .map(kind => ({ kind, properties: ['*'], assert: true, retractOwn: true }));
