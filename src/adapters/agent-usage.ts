/** Current agent-usage vertices as the kind and run pages read them. */
import { byCodePoint } from '../model/order.js';
import { withSpan } from '../obs/trace.js';
import { loadAssertionsBatch, selectedVertexValuesSql } from '../graph/assertion-read.js';
import { assertionValueTableName } from '../graph/contract.js';
import { AGENT_USAGE, AGENT_USAGE_FIELDS } from '../graph/system-contract.js';
import type { AgentUsageAmount, AgentUsageRecord } from '../graph/agent-usage.js';
import type { DatabaseOwner } from './database-owner.js';
import type { SqlExecutor } from '../sql-driver.js';

export type { AgentUsageRecord } from '../graph/agent-usage.js';

const properties = ['$exists', ...AGENT_USAGE_FIELDS.map(field => field.name).filter(name => name !== 'label')];

type UsageReadDatabase = Pick<DatabaseOwner, 'location' | 'transaction'>;

function usageOrder(left: AgentUsageRecord, right: AgentUsageRecord): number {
  return byCodePoint(left.run, right.run) || byCodePoint(left.unit, right.unit)
    || byCodePoint(left.kind, right.kind) || byCodePoint(left.field, right.field)
    || byCodePoint(left.model ?? '', right.model ?? '') || (left.generation ?? 0) - (right.generation ?? 0)
    || (left.attempt ?? 0) - (right.attempt ?? 0) || (left.turn ?? 0) - (right.turn ?? 0);
}

function numberOf(value: unknown, subject: string, property: string, integer = true): number {
  const count = Number(value);
  if ((typeof value !== 'number' && (typeof value !== 'string' || value === '')) ||
      !Number.isFinite(count) || (integer && !Number.isSafeInteger(count))) {
    throw new Error(`${import.meta.path}:21: agent-usage ${subject} has an unreadable ${property} value: ${JSON.stringify(value)}`);
  }
  return count;
}

function recordOf(values: Record<string, unknown>, uid: string): AgentUsageRecord {
  const costs = (values.cost as readonly { amount: string; currency: string }[])
    .map(({ amount, currency }) => ({ amount: numberOf(amount, uid, `cost (${currency})`, false), currency }));
  return {
    run: values.run_name as string, unit: values.unit_name as string,
    plugin: values.plugin as string, pluginVersion: values.plugin_version as string,
    kind: values.kind as string, field: values.field as string,
    model: values.model_effective as AgentUsageRecord['model'],
    modelRequested: values.model_requested as AgentUsageRecord['model'],
    modelConfirmed: values.model_confirmed as AgentUsageRecord['model'],
    modelReported: values.model_reported as AgentUsageRecord['model'],
    ...(values.acp_session == null ? {} : { acpSession: values.acp_session as NonNullable<AgentUsageRecord['acpSession']> }),
    generation: values.generation as number | null, attempt: values.attempt as number | null, turn: values.turn as number | null,
    inputTokens: numberOf(values.input_tokens, uid, 'input_tokens'),
    outputTokens: numberOf(values.output_tokens, uid, 'output_tokens'),
    cachedWriteTokens: numberOf(values.cache_write_tokens, uid, 'cache_write_tokens'),
    cachedReadTokens: numberOf(values.cache_read_tokens, uid, 'cache_read_tokens'),
    totalTokens: numberOf(values.total_tokens, uid, 'total_tokens'),
    cost: costs.length === 1 ? costs[0]! : null, costs, turns: values.turns as number,
    reported: values.reported as boolean, stopped: values.stopped as AgentUsageRecord['stopped'],
    stoppedScope: values.stopped_scope as AgentUsageRecord['stoppedScope'],
    estimate: values.estimate as boolean | null, final: values.is_final as boolean, updatedAt: values.updated_at as string,
  };
}

async function readUsage(owner: UsageReadDatabase, field: 'kind' | 'run_name', values: readonly string[], unit?: string): Promise<AgentUsageRecord[]> {
  return await owner.transaction('snapshot', tx => readUsageIn(tx, owner.location, field, values, { unit }));
}

async function readUsageIn(
  tx: SqlExecutor, location: string, field: 'kind' | 'run_name', values: readonly string[],
  { unit, runs }: { readonly unit?: string | undefined; readonly runs?: readonly string[] } = {},
): Promise<AgentUsageRecord[]> {
  const [assertions] = await loadAssertionsBatch(tx, [{
    kind: AGENT_USAGE, sort: 'vertex', properties,
    subjectLookups: [
      { field, values },
      ...(unit === undefined ? [] : [{ field: 'unit_name', values: [unit] }]),
      ...(runs === undefined ? [] : [{ field: 'run_name', values: runs }]),
    ],
  }], { currentValues: true });
  const current = new Map<string, Record<string, unknown>>();
  for (const assertion of assertions!) {
    if (!assertion.selected) continue;
    if (assertion.subject.type !== 'vertex') {
      throw new Error(`${import.meta.path}:72: expected a usage vertex in ${location}, found edge ${assertion.subject.id}`);
    }
    let held = current.get(assertion.subject.uid);
    if (held === undefined) {
      held = {};
      current.set(assertion.subject.uid, held);
    }
    held[assertion.property] = assertion.value;
  }
  const asked = new Set(values);
  const recent = runs === undefined ? undefined : new Set(runs);
  const records: AgentUsageRecord[] = [];
  for (const [uid, held] of current) {
    if (held.$exists !== true) continue;
    const missing = properties.filter(property => property !== 'acp_session' && !Object.hasOwn(held, property));
    if (missing.length > 0) throw new Error(`${import.meta.path}:85: agent-usage ${uid} in ${location} has no ${missing.join(', ')}`);
    if (asked.has(held[field] as string) && (unit === undefined || held.unit_name === unit)
      && (recent === undefined || recent.has(held.run_name as string))) records.push(recordOf(held, uid));
  }
  return records.sort(usageOrder);
}

/** Spend left by previous attempts of the same run and unit. */
export async function readAgentUsageRows(owner: DatabaseOwner, run: string, unit: string): Promise<AgentUsageRecord[]> {
  return await readUsage(owner, 'run_name', [run], unit);
}

export interface RunObservedUsage {
  readonly run: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedWriteTokens: number;
  readonly cachedReadTokens: number;
  readonly totalTokens: number;
  readonly cost: readonly AgentUsageAmount[];
  readonly turns: number;
  readonly reported: boolean;
  readonly rows: readonly AgentUsageRecord[];
}

export function runUsageOf(run: string, rows: readonly AgentUsageRecord[]): RunObservedUsage {
  return {
    run,
    inputTokens: rows.reduce((sum, row) => sum + row.inputTokens, 0),
    outputTokens: rows.reduce((sum, row) => sum + row.outputTokens, 0),
    cachedWriteTokens: rows.reduce((sum, row) => sum + row.cachedWriteTokens, 0),
    cachedReadTokens: rows.reduce((sum, row) => sum + row.cachedReadTokens, 0),
    totalTokens: rows.reduce((sum, row) => sum + row.totalTokens, 0),
    cost: amountsOf(rows.flatMap(row => row.costs ?? (row.cost === null ? [] : [row.cost]))),
    turns: rows.reduce((sum, row) => sum + row.turns, 0),
    reported: rows.some(row => row.reported),
    rows,
  };
}

/** A run the store holds no row for. */
export function noRunUsage(run: string): RunObservedUsage {
  return runUsageOf(run, []);
}

/** A page of runs uses one indexed graph statement, including the case where some runs have no spend. */
export async function readRunObservedUsages(owner: UsageReadDatabase, runs: readonly string[]): Promise<Map<string, RunObservedUsage>> {
  return await withSpan('db.agent-usage.readRunObservedUsages', { 'db.system': 'postgres' }, async () => {
    const asked = [...new Set(runs.filter(run => run !== ''))].sort(byCodePoint);
    const byRun = new Map<string, AgentUsageRecord[]>(asked.map(run => [run, []]));
    if (asked.length > 0) {
      for (const row of await readUsage(owner, 'run_name', asked)) byRun.get(row.run)!.push(row);
    }
    return new Map([...byRun].map(([run, rows]) => [run, runUsageOf(run, rows)]));
  });
}

export async function readRunObservedUsage(owner: UsageReadDatabase, run: string): Promise<RunObservedUsage> {
  return (await readRunObservedUsages(owner, [run])).get(run) ?? noRunUsage(run);
}

export interface KindUsageRun {
  readonly run: string;
  readonly at: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedWriteTokens: number;
  readonly cachedReadTokens: number;
  readonly totalTokens: number;
  readonly cost: readonly AgentUsageAmount[];
  readonly stopped: 'tokens' | 'cost' | null;
  readonly rows: readonly AgentUsageRecord[];
}

export interface KindUsageView {
  readonly kind: string;
  readonly runs: readonly KindUsageRun[];
  readonly moreRuns: boolean;
  readonly total: { readonly inputTokens: number; readonly outputTokens: number; readonly cachedWriteTokens: number; readonly cachedReadTokens: number; readonly totalTokens: number; readonly cost: readonly AgentUsageAmount[]; readonly runs: number };
}

export const KIND_USAGE_RUNS = 10;

function amountsOf(rows: readonly AgentUsageAmount[]): AgentUsageAmount[] {
  const byCurrency = new Map<string, number>();
  for (const row of rows) byCurrency.set(row.currency, (byCurrency.get(row.currency) ?? 0) + row.amount);
  return [...byCurrency].map(([currency, amount]) => ({ currency, amount: Number(amount.toFixed(6)) }))
    .sort((left, right) => byCodePoint(left.currency, right.currency));
}

export async function readKindUsage(owner: DatabaseOwner, kind: string): Promise<KindUsageView> {
  return await owner.transaction('snapshot', async tx => {
    const parameters: unknown[] = [kind, KIND_USAGE_RUNS];
    const parameter = (value: unknown): string => `$${parameters.push(value)}`;
    const fields = ['cache_read_tokens', 'cache_write_tokens', 'input_tokens', 'output_tokens', 'total_tokens'] as const;
    const selected = selectedVertexValuesSql(AGENT_USAGE, ['$exists', 'cost', 'kind', 'run_name', 'updated_at', ...fields], `
      SELECT DISTINCT link.to_node AS id
      FROM "${assertionValueTableName(AGENT_USAGE, 'vertex', 'kind')}" v
      JOIN assertion_vertex_subject subject USING (assertion_id)
      JOIN edge link ON link.id=subject.subject_edge_id
      WHERE v.value=$1`, parameter);
    const { rows: [summary] } = await withSpan('db.agent-usage.kind-summary', { 'db.system': 'postgres' }, () => tx.query<Record<typeof fields[number], string> & {
      runs: string;
      recent: { run: string; at: string }[];
      cost: { amount: string; currency: string }[];
      invalid: string | null;
    }>(`
      WITH usage AS MATERIALIZED (
        SELECT id, properties, properties->>'run_name' AS run
        FROM (${selected}) v
        WHERE properties->>'$exists'='true' AND properties->>'kind'=$1
      ), run_times AS (
        SELECT run, max((properties->>'updated_at')::timestamptz) AS at FROM usage GROUP BY run
      ), recent AS (
        SELECT run, at FROM run_times ORDER BY at DESC, run COLLATE "C" DESC LIMIT $2
      ), amounts AS (
        SELECT amount.currency, sum(amount.amount)::text AS amount
        FROM usage CROSS JOIN LATERAL jsonb_to_recordset(properties->'cost') AS amount(currency text, amount numeric)
        GROUP BY amount.currency
      )
      SELECT ${fields.map(field => `coalesce(sum((properties->>'${field}')::numeric),0)::text AS ${field}`).join(', ')},
        count(DISTINCT run)::text AS runs,
        min(id) FILTER (WHERE NOT properties ?& ARRAY['cost', 'run_name', 'updated_at', ${fields.map(field => `'${field}'`).join(', ')}])::text AS invalid,
        (SELECT coalesce(jsonb_agg(recent ORDER BY at DESC, run COLLATE "C" DESC),'[]') FROM recent) AS recent,
        (SELECT coalesce(jsonb_agg(amounts ORDER BY currency COLLATE "C"),'[]') FROM amounts) AS cost
      FROM usage`, parameters));
    const location = `kind ${kind} in ${owner.location}`;
    if (summary!.invalid !== null) throw new Error(`${import.meta.path}:225: usage vertex ${summary!.invalid} has missing values for ${location}`);
    const recent = summary!.recent;
    const grouped = new Map<string, AgentUsageRecord[]>(recent.map(({ run }) => [run, []]));
    for (const row of await readUsageIn(tx, owner.location, 'kind', [kind], { runs: recent.map(({ run }) => run) })) {
      grouped.get(row.run)!.push(row);
    }
    const runs = numberOf(summary!.runs, location, 'runs');
    return {
      kind,
      runs: recent.map(({ run, at }) => {
        const lines = grouped.get(run)!.sort((left, right) => byCodePoint(left.plugin, right.plugin)
          || byCodePoint(left.field, right.field) || byCodePoint(left.model ?? '', right.model ?? '') || usageOrder(left, right));
        const { inputTokens, outputTokens, cachedWriteTokens, cachedReadTokens, totalTokens, cost } = runUsageOf(run, lines);
        return { run, at: new Date(at).toISOString(), inputTokens, outputTokens, cachedWriteTokens, cachedReadTokens, totalTokens, cost,
          stopped: lines.find(line => line.stopped !== null)?.stopped ?? null, rows: lines };
      }),
      moreRuns: runs > recent.length,
      total: {
        inputTokens: numberOf(summary!.input_tokens, location, 'input_tokens'),
        outputTokens: numberOf(summary!.output_tokens, location, 'output_tokens'),
        cachedWriteTokens: numberOf(summary!.cache_write_tokens, location, 'cache_write_tokens'),
        cachedReadTokens: numberOf(summary!.cache_read_tokens, location, 'cache_read_tokens'),
        totalTokens: numberOf(summary!.total_tokens, location, 'total_tokens'),
        cost: summary!.cost.map(({ currency, amount }) => ({ currency, amount: numberOf(amount, location, `cost (${currency})`, false) })),
        runs,
      },
    };
  });
}
