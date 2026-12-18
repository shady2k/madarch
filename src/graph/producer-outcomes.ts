import type { SqlExecutor } from '../sql-driver.js';
import type { FillStateSnapshotDatabase } from './fill-state.js';
import { producerSucceeded, type ProducerEnd, type ProducerOutcome, type ProducerRunOutcome } from '../fill/producer-outcomes.js';
import { edgeRowsIn, readNodeIdIn, readRecordsIn, readRunGraphUidIn, readSubjectsByValueIn, readUnitsIn, readOutcomeUnitsIn, runBaselineIdIn } from './fill-state.js';
import type { AssertionRecord } from './records.js';
import { withSpan } from '../obs/trace.js';

type OutcomeUnit = Pick<AssertionRecord, 'id' | 'uid' | 'values'>;

/** Read both relations at the named endpoint through their respective indexes in one statement. */
async function producerRunLinks(executor: SqlExecutor, ids: readonly number[], endpoint: 'run' | 'unit') {
  const ownEnd = endpoint === 'run' ? 'to_node' : 'from_node';
  const inheritedEnd = endpoint === 'run' ? 'from_node' : 'to_node';
  const {rows} = await withSpan('graph.fill.outcome-links', {}, () => executor.query<{
    readonly from_node: string; readonly to_node: string; readonly inherited: boolean;
  }>(`
    WITH held AS MATERIALIZED (SELECT DISTINCT unnest($1::bigint[]) AS id), links AS (
      SELECT e.*, false AS inherited FROM held CROSS JOIN LATERAL (
        SELECT id,from_node,to_node FROM edge
        WHERE ${ownEnd}=held.id AND entity_id=(SELECT id FROM entity WHERE name='system.unit-run') OFFSET 0
      ) e
      UNION ALL
      SELECT e.*, true AS inherited FROM held CROSS JOIN LATERAL (
        SELECT id,from_node,to_node FROM edge
        WHERE ${inheritedEnd}=held.id AND entity_id=(SELECT id FROM entity WHERE name='system.run-inherited-unit') OFFSET 0
      ) e
    )
    SELECT from_node::text,to_node::text,inherited FROM links ORDER BY id`, [ids]));
  return rows.map(row => ({ from: Number(row.from_node), to: Number(row.to_node), inherited: row.inherited }));
}

/**
 * Resolve outcome units for a proven no-op run whose coverage is recorded via `baseline-run`
 * instead of per-unit `system.run-inherited-unit` edges. Matches `readRunInheritedUnitsIn`:
 * keeps all inherited units and all published own units of the baseline run, taking the highest
 * generation per unit name if the baseline run replaced an own generation within the same run.
 */
async function baselineOutcomeUnitsIn(executor: SqlExecutor, runNodeId: number, runId: string): Promise<OutcomeUnit[]> {
  const visited = new Set<string>([runId]);
  let cursorNodeId = runNodeId;
  for (;;) {
    const baselineRunId = await runBaselineIdIn(executor, cursorNodeId);
    if (baselineRunId === undefined || visited.has(baselineRunId)) return [];
    visited.add(baselineRunId);
    const baseUid = await readRunGraphUidIn(executor, baselineRunId);
    if (baseUid === undefined) return [];
    const baseNodeId = await readNodeIdIn(executor, baseUid);
    if (baseNodeId === undefined) return [];
    const links = await producerRunLinks(executor, [baseNodeId], 'run');
    if (links.length > 0) {
      const ownIds = new Set<number>();
      const inheritedIds = new Set<number>();
      for (const link of links) {
        if (link.inherited) inheritedIds.add(link.to);
        else ownIds.add(link.from);
      }
      const loaded = await readOutcomeUnitsIn(executor, [...new Set([...ownIds, ...inheritedIds])]);
      const byUnit = new Map<string, OutcomeUnit>();
      for (const unit of loaded) {
        const isInherited = inheritedIds.has(unit.id);
        const isPublishedOwn = ownIds.has(unit.id) && unit.values['published_at'] !== undefined && unit.values['published_at'] !== null;
        if (!isInherited && !isPublishedOwn) continue;
        const unitName = String(unit.values['unit_name']);
        const generation = Number(unit.values['generation']);
        const held = byUnit.get(unitName);
        if (held === undefined || generation > Number(held.values['generation'])) byUnit.set(unitName, unit);
      }
      return [...byUnit.values()];
    }
    cursorNodeId = baseNodeId;
  }
}

/** The units a request is about: the run's own, the named unit's, or — for no subject — every unit. */
async function producerUnits(
  executor: SqlExecutor,
  options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number },
  supplied?: { readonly runNodeId: number; readonly units: readonly AssertionRecord[] },
): Promise<{ readonly units: OutcomeUnit[]; readonly baselineAliasRunId?: string }> {
  if (supplied !== undefined) {
    const inherited = await edgeRowsIn(executor, 'system.run-inherited-unit', 'from', [supplied.runNodeId]);
    if (supplied.units.length === 0 && inherited.length === 0 && options.runId !== undefined) {
      const baselineUnits = await baselineOutcomeUnitsIn(executor, supplied.runNodeId, options.runId);
      return baselineUnits.length > 0 ? { units: baselineUnits, baselineAliasRunId: options.runId } : { units: [] };
    }
    const ownIds = new Set(supplied.units.map(unit => unit.id));
    return { units: [...supplied.units, ...await readOutcomeUnitsIn(executor, [...new Set(inherited.map(edge => edge.to))].filter(id => !ownIds.has(id)))] };
  }
  if (options.runId !== undefined) {
    const uid = await readRunGraphUidIn(executor, options.runId);
    if (uid === undefined) return { units: [] };
    const run = await readNodeIdIn(executor, uid);
    if (run === undefined) return { units: [] };
    // The run's own units and the published units it inherited: both answer for this run.
    const links = await producerRunLinks(executor, [run], 'run');
    if (links.length === 0) {
      const baselineUnits = await baselineOutcomeUnitsIn(executor, run, options.runId);
      return baselineUnits.length > 0 ? { units: baselineUnits, baselineAliasRunId: options.runId } : { units: [] };
    }
    const ids = links.map(edge => edge.inherited ? edge.to : edge.from);
    return { units: await readOutcomeUnitsIn(executor, [...new Set(ids)]) };
  }
  if (options.unitId !== undefined) {
    const subjects = await readSubjectsByValueIn(executor, 'system.unit', 'unit_name', options.unitId);
    const units = await readUnitsIn(executor, subjects.map((subject) => subject.id));
    return { units: units.filter((unit) => options.generation === undefined || unit.values['generation'] === options.generation) };
  }
  // No subject is named: every unit is what the request is about.
  return { units: await readUnitsIn(executor) };
}

/**
 * The completions of exactly the units a reader selected, with the aliases the runs that inherited them
 * hold. Every link and every inheritance is read once and indexed, so a reader that names its units pays
 * for those units instead of for the whole run (`readRunUnitsIn`) and never rescans the link arrays once
 * per unit when a run holds many completed partitions.
 */
async function producerOutcomesOfIn(
  executor: SqlExecutor,
  selected: readonly OutcomeUnit[],
  options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number } = {},
  baselineAliasRunId?: string,
): Promise<ProducerRunOutcome[]> {
  const units = selected.filter((unit) => unit.values.outcome !== undefined);
  if (units.length === 0) return [];
  // Each unit's run is its own edge, and the units it was inherited into are its own incoming edges.
  const links = await producerRunLinks(executor, units.map(unit => unit.id), 'unit');
  const linksByUnit = new Map<number, number[]>();
  const inheritedByUnit = new Map<number, number[]>();
  const runIds = new Set<number>();
  for (const link of links) {
    const [index, unit, run] = link.inherited ? [inheritedByUnit, link.to, link.from] : [linksByUnit, link.from, link.to];
    index.set(unit, [...index.get(unit) ?? [], run]);
    runIds.add(run);
  }
  const runs = new Map((await readRecordsIn(executor, 'vertex', 'system.run', ['run_name'], [...runIds])).map(run => [run.id, run]));
  const outcomes: ProducerRunOutcome[] = units.flatMap(unit => {
    const values = unit.values;
    const runEdges = linksByUnit.get(unit.id) ?? [];
    const run = runEdges.length === 1 ? runs.get(runEdges[0]!) : undefined;
    if (runEdges.length !== 1 || run === undefined) throw new Error(`${import.meta.path}:17: producer unit ${unit.uid} requires exactly one active system.unit-run endpoint`);
    const runId = String(run.values['run_name']);
    const unitId = String(values['unit_name']);
    const generation = Number(values['generation']);
    if (options.unitId !== undefined && options.unitId !== unitId) return [];
    if (options.generation !== undefined && options.generation !== generation) return [];
    const outcome: ProducerRunOutcome = { runId, unitId, generation, plugin: String(values['producer']), kind: String(values['produced_kind']), outcome: values.outcome as ProducerOutcome, produced: Number(values['produced']),
      ...(values['end_state'] === undefined ? {} : { end: String(values['end_state']) as ProducerEnd }),
      ...(values['problems'] === undefined ? {} : { problems: Number(values['problems']) }),
      ...(values['reason'] === undefined ? {} : { reason: String(values['reason']) }),
      ...(values['producer_version'] === undefined ? {} : { producerVersion: String(values['producer_version']) }),
    };
    const aliases = (inheritedByUnit.get(unit.id) ?? []).map((edge) => {
      const inheritingRun = runs.get(edge);
      if (inheritingRun === undefined) throw new Error(`${import.meta.path}:30: inherited producer unit ${unit.uid} has no active run endpoint`);
      // The alias renames the run and, where the producer succeeded, the outcome — never the completion's own
      // decorations: `end` and `problems` stay what the run that produced the answer recorded, so an answer a
      // finalizer may not act on stays that way through the inheritance. The run that answered keeps its own name
      // beside the alias, so a reader of the inheriting run can say the generation was reused from an earlier run
      // (ALX-3959).
      return { ...outcome, runId: String(inheritingRun.values['run_name']), producedIn: outcome.runId, sourceOutcome: outcome.outcome, ...(producerSucceeded(outcome.outcome) ? { outcome: 'unchanged' as const } : {}) };
    });
    const baselineAlias: ProducerRunOutcome[] = baselineAliasRunId === undefined ? [] : [{
      ...outcome,
      runId: baselineAliasRunId,
      producedIn: outcome.runId,
      sourceOutcome: outcome.outcome,
      ...(producerSucceeded(outcome.outcome) ? { outcome: 'unchanged' as const } : {}),
    }];
    return [outcome, ...aliases, ...baselineAlias].filter(result => options.runId === undefined || result.runId === options.runId);
  });
  return outcomes.sort((a, b) => a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : a.generation - b.generation || (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0));
}

/** Producer completion is an ordinary unit assertion, never a private draft read. */
export async function readProducerOutcomesIn(executor: SqlExecutor, options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number }, supplied?: { readonly runNodeId: number; readonly units: readonly AssertionRecord[] }): Promise<ProducerRunOutcome[]> {
  const { units, baselineAliasRunId } = await producerUnits(executor, options, supplied);
  return await producerOutcomesOfIn(executor, units, options, baselineAliasRunId);
}

export async function readProducerOutcomes(database: FillStateSnapshotDatabase, options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number }): Promise<ProducerRunOutcome[]> {
  return await database.transaction('snapshot', async (executor) => await readProducerOutcomesIn(executor, options));
}
