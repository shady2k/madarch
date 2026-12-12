/** Admission of an agent turn's spend through the graph's one writer. */
import type { SqlExecutor } from '../sql-driver.js';
import type { GraphContract } from './contract.js';
import { AGENT_USAGE, AGENT_USAGE_RUN, AGENT_USAGE_UNIT } from './system-contract.js';
import { keyUid } from './uid.js';
import { publishGraphDrafts, type GraphDrafts, type WriteCapability } from './write.js';

export interface AgentUsageAmount {
  readonly amount: number;
  readonly currency: string;
}

export interface AgentUsageAccuracy {
  readonly accuracy: 'reported' | 'estimated' | 'unknown';
  /** Known tokens account for only part of the run when some turns have no token figures. */
  readonly incomplete: boolean;
}

export type AgentUsageStopScope = 'plugin' | 'run' | 'unit';

/** One kind, field and model as the run's usage vertices state it. */
export interface AgentUsageLine extends AgentUsageAccuracy {
  readonly kind: string;
  readonly field: string;
  /** The model the adapter named; `''` when it named none. */
  readonly model: string;
  readonly plugin: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** The tokens the agent wrote into its cache. */
  readonly cachedWriteTokens: number;
  /** The tokens the agent read back from its cache, included in the run's explicit token cap. */
  readonly cachedReadTokens: number;
  /** The sum of the turns' reported totals, with counts or estimates used where no total was reported. */
  readonly totalTokens: number;
  readonly cost: readonly { readonly currency: string; readonly amount: number }[];
  readonly turns: number;
  /** The bound that ended this line's run, and which declaration it was. */
  readonly stopped: { readonly bound: 'tokens' | 'cost'; readonly scope: AgentUsageStopScope } | null;
}

/** What the run's model calls cost, as recorded in the graph (madarch-stm0.4, decision 0035, item 22). */
export interface AgentUsageReport extends AgentUsageAccuracy {
  readonly lines: readonly AgentUsageLine[];
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedWriteTokens: number;
  readonly cachedReadTokens: number;
  /** Provider-confirmed new tokens used for the soft pause. Null when no turn reported token data. */
  readonly newTokens: number | null;
  readonly totalTokens: number;
  readonly cost: readonly { readonly currency: string; readonly amount: number }[];
  readonly turns: number;
  /** The bounds the run crossed, in code point order of the turn records. */
  readonly stops: readonly { readonly kind: string; readonly field: string; readonly model: string; readonly bound: 'tokens' | 'cost'; readonly scope: AgentUsageStopScope }[];
}

/** Raw counters at the last durable point in one ACP session. Spend fields remain deltas. */
export interface AgentUsageSession {
  readonly id: string;
  readonly tokens: Partial<Pick<AgentUsageRecord, 'inputTokens' | 'outputTokens' | 'cachedWriteTokens' | 'cachedReadTokens' | 'totalTokens'>>;
  readonly costs: readonly AgentUsageAmount[];
}

/** The figures the meter or a run's API can read from one usage vertex. */
export interface AgentUsageRecord {
  readonly run: string;
  readonly unit: string;
  readonly plugin: string;
  readonly pluginVersion: string;
  readonly kind: string;
  readonly field: string;
  readonly model: string | null;
  readonly modelRequested?: string | null;
  readonly modelConfirmed?: string | null;
  readonly modelReported?: string | null;
  readonly acpSession?: AgentUsageSession;
  readonly generation?: number | null;
  readonly attempt?: number | null;
  readonly turn?: number | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedWriteTokens: number;
  readonly cachedReadTokens: number;
  readonly totalTokens: number;
  /** Compatibility projection for a row that has exactly one currency. */
  readonly cost: AgentUsageAmount | null;
  readonly costs?: readonly AgentUsageAmount[];
  readonly turns: number;
  readonly reported: boolean;
  readonly stopped: 'tokens' | 'cost' | null;
  readonly stoppedScope: AgentUsageStopScope | null;
  readonly estimate?: boolean | null;
  readonly final?: boolean;
  readonly updatedAt?: string;
}

/** Keep the exact bigint and decimal representations while admitting historical data. */
type GraphUsageRecord = Omit<AgentUsageRecord, 'inputTokens' | 'outputTokens' | 'cachedWriteTokens' | 'cachedReadTokens' | 'totalTokens' | 'costs'> & {
  readonly inputTokens: number | string;
  readonly outputTokens: number | string;
  readonly cachedWriteTokens: number | string;
  readonly cachedReadTokens: number | string;
  readonly totalTokens: number | string;
  readonly costs?: readonly { readonly amount: number | string; readonly currency: string }[];
};

export interface AgentUsageDraft {
  readonly record: GraphUsageRecord;
  readonly runUid?: string;
  readonly unitUid?: string;
}

export function agentUsageUid(record: Pick<AgentUsageRecord, 'run' | 'unit' | 'generation' | 'attempt' | 'turn' | 'kind' | 'field' | 'model'>): string {
  return keyUid(AGENT_USAGE, record.turn == null
    ? ['legacy', record.run, record.unit, record.kind, record.field, JSON.stringify(record.model)]
    : ['turn', record.run, record.unit, String(record.generation), String(record.attempt), String(record.turn)]);
}

export function agentUsageValues(record: GraphUsageRecord): Record<string, unknown> {
  return {
    run_name: record.run, unit_name: record.unit, plugin: record.plugin, plugin_version: record.pluginVersion,
    kind: record.kind, field: record.field, model_effective: record.model,
    model_requested: record.modelRequested ?? null, model_confirmed: record.modelConfirmed ?? null,
    model_reported: record.modelReported ?? null, generation: record.generation ?? null,
    attempt: record.attempt ?? null, turn: record.turn ?? null, acp_session: record.acpSession ?? null,
    input_tokens: record.inputTokens, output_tokens: record.outputTokens,
    cache_write_tokens: record.cachedWriteTokens, cache_read_tokens: record.cachedReadTokens, total_tokens: record.totalTokens,
    cost: (record.costs ?? (record.cost === null ? [] : [record.cost])).map(({ amount, currency }) => ({
      amount: typeof amount === 'number' ? amount.toFixed(6) : amount, currency,
    })),
    turns: record.turns, reported: record.reported, stopped: record.stopped, stopped_scope: record.stoppedScope,
    estimate: record.estimate ?? null, is_final: record.final ?? true,
    updated_at: record.updatedAt ?? new Date().toISOString(),
  };
}

export async function publishAgentUsage(
  tx: SqlExecutor, contract: GraphContract, binding: WriteCapability, usage: readonly AgentUsageDraft[],
): Promise<void> {
  const source = { producer: binding.sourceUid, producerVersion: binding.contractVersion ?? 'system' };
  const vertices: GraphDrafts['vertices'][number][] = [];
  const edges: NonNullable<GraphDrafts['edges']>[number][] = [];
  for (const { record, runUid, unitUid } of usage) {
    const from = { kind: AGENT_USAGE, uid: agentUsageUid(record), key: {} };
    vertices.push({ ...from, ...source, values: agentUsageValues(record) });
    if (runUid !== undefined) edges.push({ kind: AGENT_USAGE_RUN, from, to: { kind: 'system.run', uid: runUid, key: {} }, ...source });
    if (unitUid !== undefined) edges.push({ kind: AGENT_USAGE_UNIT, from, to: { kind: 'system.unit', uid: unitUid, key: {} }, ...source });
  }
  await publishGraphDrafts(tx, contract, { vertices, edges, removals: [] }, binding.context);
}
