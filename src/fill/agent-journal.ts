/**
 * The compact journal one agent turn keeps in memory, before the graph holds it (madarch-47vw.1, the contract's rule 4).
 * It is the turn's own account of what the host confirmed, in the order the host accepted it, and nothing else: no ACP
 * title, argument, result, error message, path, home folder, secret or hidden thought ever enters it.
 *
 * What it may hold:
 * - a step of the agent's LAST complete plan: its position and state, and a label that is one of the engine's own static
 *   categories, or the words that say no description was shown. An empty plan clears the section;
 * - a card of a call the HOST confirmed — the name of a tool madarch itself answered, never the agent's title for it —
 *   and its state. Updates of one `toolCallId` move the same card instead of adding another;
 * - the budget is the exchange's own (300 records, 128 KiB of UTF-8): a record that does not fit is dropped, the count of
 *   what was dropped is stated, and a reader is never shown less than the journal holds without being told.
 */
import { MAX_STEPS } from './agent-exchange.js';
import type { AgentJournalEntry, AgentJournalEntryState } from '../graph/agent-journal.js';

/** The exchange's own byte bound for the steps of one turn (madarch-64o5.88), reused rather than invented anew. */
export const AGENT_JOURNAL_MAX_BYTES = 128 * 1024;
/** The static categories a plan step may be labelled with: the engine's own phases, and no sentence of the agent's. */
export const AGENT_JOURNAL_PLAN_LABELS = ['Read graph', 'Check evidence', 'Submit facts'] as const;
/** What a step whose words match no static category is shown with: the plan keeps its structure, not its prose. */
export const AGENT_JOURNAL_LABEL_UNAVAILABLE = 'description unavailable';
export interface AgentJournalSnapshot {
  /** The records the journal holds, in acceptance order. */
  readonly entries: readonly AgentJournalEntry[];
  /** How many records the budget left out; zero when the whole journal fits. */
  readonly dropped: number;
}

/** The words one plan step's label is built from: the static categories only. */
export function planLabelOf(content: unknown): string {
  return typeof content === 'string' && (AGENT_JOURNAL_PLAN_LABELS as readonly string[]).includes(content)
    ? content : AGENT_JOURNAL_LABEL_UNAVAILABLE;
}

export function planStateOf(status: unknown): AgentJournalEntryState {
  return status === 'in_progress' || status === 'completed' ? status : 'pending';
}

function bytesOf(entry: AgentJournalEntry): number {
  return Buffer.byteLength(JSON.stringify({ kind: entry.kind, state: entry.state ?? null, tool: entry.tool ?? null, label: entry.label ?? null, assertionUid: entry.assertionUid ?? null }), 'utf8');
}

/**
 * One attempt's journal while its turn runs. Only entries admitted within the budget are retained, in acceptance order.
 */
export class AgentJournalRecorder {
  private readonly cards = new Map<string, AgentJournalEntry>();
  private entries: AgentJournalEntry[] = [];
  private bytes = 0;
  private planBytes = 0;
  private droppedPlan = 0;
  private droppedCalls = 0;

  private admit(entry: AgentJournalEntry, bytes: number): boolean {
    if (this.entries.length >= MAX_STEPS || this.bytes + bytes > AGENT_JOURNAL_MAX_BYTES) return false;
    this.entries.push(entry);
    this.bytes += bytes;
    return true;
  }

  /** The last complete plan: it replaces the previous one, and an empty plan clears the section. */
  planOf(entries: unknown): void {
    this.entries = this.entries.filter(entry => entry.kind !== 'plan-step');
    this.bytes -= this.planBytes;
    this.planBytes = 0;
    this.droppedPlan = 0;
    if (!Array.isArray(entries)) return;
    for (const step of entries) {
      if (step === null || typeof step !== 'object') continue;
      if (this.entries.length >= MAX_STEPS) {
        this.droppedPlan += 1;
        continue;
      }
      const { content, status } = step as { content?: unknown; status?: unknown };
      const entry: AgentJournalEntry = { kind: 'plan-step', label: planLabelOf(content), state: planStateOf(status) };
      const bytes = bytesOf(entry);
      if (this.admit(entry, bytes)) this.planBytes += bytes;
      else this.droppedPlan += 1;
    }
  }

  /** A call the host answered: a supported tool of madarch's own, with the state the host read from its answer. */
  toolCall(id: string, tool: string, state: AgentJournalEntryState, assertionUid?: string): void {
    const held = this.cards.get(id);
    if (held === undefined) {
      if (this.entries.length >= MAX_STEPS) {
        this.droppedCalls += 1;
        return;
      }
      const card: AgentJournalEntry = { kind: 'tool-call', tool, state, ...(assertionUid === undefined ? {} : { assertionUid }) };
      if (this.admit(card, bytesOf(card))) this.cards.set(id, card);
      else this.droppedCalls += 1;
      return;
    }
    const card = { ...held, state };
    const index = this.entries.indexOf(held);
    const bytes = bytesOf(card);
    this.bytes -= bytesOf(held);
    if (this.bytes + bytes > AGENT_JOURNAL_MAX_BYTES) {
      this.entries.splice(index, 1);
      this.cards.delete(id);
      this.droppedCalls += 1;
      return;
    }
    this.bytes += bytes;
    this.entries[index] = card;
    this.cards.set(id, card);
  }

  snapshot(): AgentJournalSnapshot {
    return { entries: [...this.entries], dropped: this.droppedPlan + this.droppedCalls };
  }
}
