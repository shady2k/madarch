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
/** The states a plan step or a card may stand in, as ACP names them; anything else is read as no state at all. */
const STATES: Readonly<Record<string, AgentJournalEntryState>> = {
  pending: 'pending', in_progress: 'in_progress', completed: 'completed', failed: 'failed',
};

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
  return typeof status === 'string' && status in STATES ? STATES[status]! : 'pending';
}

function bytesOf(entry: AgentJournalEntry): number {
  return Buffer.byteLength(JSON.stringify({ kind: entry.kind, state: entry.state ?? null, tool: entry.tool ?? null, label: entry.label ?? null }), 'utf8');
}

/** One card, kept by the transport's `toolCallId` so updates of one call never become a second call. */
interface Card {
  readonly tool: string;
  state: AgentJournalEntryState;
}

/**
 * One attempt's journal while its turn runs. `plan` replaces the section the previous complete plan stated; `toolCall`
 * moves the card of a call the host already confirmed; `snapshot` answers what fits the budget, in acceptance order.
 */
export class AgentJournalRecorder {
  private cards = new Map<string, Card>();
  /** Acceptance order: the plan steps of the last plan, and the cards, as the host met them. */
  private order: ({ readonly sort: 'plan'; readonly index: number } | { readonly sort: 'card'; readonly id: string })[] = [];
  private plan: readonly { readonly label: string; readonly state: AgentJournalEntryState }[] = [];

  /** The last complete plan: it replaces the previous one, and an empty plan clears the section. */
  planOf(entries: unknown): void {
    const steps = Array.isArray(entries) ? entries : [];
    const kept = steps.flatMap(step => step !== null && typeof step === 'object'
      ? [{ label: planLabelOf((step as { content?: unknown }).content), state: planStateOf((step as { status?: unknown }).status) }]
      : []);
    this.plan = kept;
    this.order = this.order.filter(item => item.sort !== 'plan');
    kept.forEach((_, index) => this.order.push({ sort: 'plan', index }));
  }

  /** A call the host answered: a supported tool of madarch's own, with the state the host read from its answer. */
  toolCall(id: string, tool: string, state: AgentJournalEntryState): void {
    const held = this.cards.get(id);
    if (held === undefined) {
      this.cards.set(id, { tool, state });
      this.order.push({ sort: 'card', id });
      return;
    }
    // One call keeps one card: an update moves it, and never renames a tool the host already confirmed.
    held.state = state;
  }

  /** The cards' own view, for a caller that must resolve a reading card's file before the snapshot is taken. */
  cardIds(): string[] {
    return [...this.cards.keys()].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  }

  snapshot(): AgentJournalSnapshot {
    const entries: AgentJournalEntry[] = [];
    let bytes = 0;
    let dropped = 0;
    for (const item of this.order) {
      const entry: AgentJournalEntry = item.sort === 'plan'
        ? { kind: 'plan-step', state: this.plan[item.index]!.state, label: this.plan[item.index]!.label }
        : { kind: 'tool-call', state: this.cards.get(item.id)!.state, tool: this.cards.get(item.id)!.tool };
      const size = bytesOf(entry);
      if (entries.length >= MAX_STEPS || bytes + size > AGENT_JOURNAL_MAX_BYTES) { dropped += 1; continue; }
      entries.push(entry);
      bytes += size;
    }
    return { entries, dropped };
  }
}
