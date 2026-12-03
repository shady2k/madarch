import type { SqlExecutor } from '../sql-driver.js';
import type { FillStateSnapshotDatabase } from './fill-state.js';
import { producerSucceeded, type ProducerEnd, type ProducerOutcome, type ProducerRunOutcome } from '../fill/producer-outcomes.js';
import { edgeRowsIn, readNodeIdIn, readRecordsIn, readRunGraphUidIn, readSubjectsByValueIn, readUnitsIn, readOutcomeUnitsIn } from './fill-state.js';
import type { AssertionRecord } from './records.js';

type OutcomeUnit = Pick<AssertionRecord, 'id' | 'uid' | 'values'>;

/** The units a request is about: the run's own, the named unit's, or — for no subject — every unit. */
async function producerUnits(executor: SqlExecutor, options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number }, supplied?: { readonly runNodeId: number; readonly units: readonly AssertionRecord[] }): Promise<OutcomeUnit[]> {
  if (supplied !== undefined) {
    const inherited = await edgeRowsIn(executor, 'system.run-inherited-unit', 'from', [supplied.runNodeId]);
    const ownIds = new Set(supplied.units.map(unit => unit.id));
    return [...supplied.units, ...await readOutcomeUnitsIn(executor, [...new Set(inherited.map(edge => edge.to))].filter(id => !ownIds.has(id)))];
  }
  if (options.runId !== undefined) {
    const uid = await readRunGraphUidIn(executor, options.runId);
    if (uid === undefined) return [];
    const run = await readNodeIdIn(executor, uid);
    if (run === undefined) return [];
    // The run's own units and the published units it inherited: both answer for this run.
    const ids = [...(await edgeRowsIn(executor, 'system.unit-run', 'to', [run])).map((edge) => edge.from),
      ...(await edgeRowsIn(executor, 'system.run-inherited-unit', 'from', [run])).map((edge) => edge.to)];
    return await readOutcomeUnitsIn(executor, [...new Set(ids)]);
  }
  if (options.unitId !== undefined) {
    const subjects = await readSubjectsByValueIn(executor, 'system.unit', 'unit_name', options.unitId);
    const units = await readUnitsIn(executor, subjects.map((subject) => subject.id));
    return units.filter((unit) => options.generation === undefined || unit.values['generation'] === options.generation);
  }
  // No subject is named: every unit is what the request is about.
  return await readUnitsIn(executor);
}

/**
 * The completions of exactly the units a reader selected, with the aliases the runs that inherited them
 * hold. Every link and every inheritance is read once and indexed, so a reader that names its units pays
 * for those units instead of for the whole run (`readRunUnitsIn`) and never rescans the link arrays once
 * per unit when a run holds many completed partitions.
 */
async function producerOutcomesOfIn(executor: SqlExecutor, selected: readonly OutcomeUnit[], options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number } = {}): Promise<ProducerRunOutcome[]> {
  const units = selected.filter((unit) => unit.values.outcome !== undefined);
  if (units.length === 0) return [];
  // Each unit's run is its own edge, and the units it was inherited into are its own incoming edges.
  const links = await edgeRowsIn(executor, 'system.unit-run', 'from', units.map((unit) => unit.id));
  const linksByUnit = new Map<number, number[]>();
  for (const link of links) linksByUnit.set(link.from, [...linksByUnit.get(link.from) ?? [], link.to]);
  const runs = new Map((await readRecordsIn(executor, 'vertex', 'system.run', ['run_name'], [...new Set(links.map((link) => link.to))])).map((run) => [run.id, run]));
  const inherited = await edgeRowsIn(executor, 'system.run-inherited-unit', 'to', units.map((unit) => unit.id));
  const inheritedByUnit = new Map<number, number[]>();
  for (const link of inherited) inheritedByUnit.set(link.to, [...inheritedByUnit.get(link.to) ?? [], link.from]);
  const inheriting = new Map((await readRecordsIn(executor, 'vertex', 'system.run', ['run_name'], [...new Set(inherited.map((link) => link.from))])).map((run) => [run.id, run]));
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
      const inheritingRun = inheriting.get(edge);
      if (inheritingRun === undefined) throw new Error(`${import.meta.path}:30: inherited producer unit ${unit.uid} has no active run endpoint`);
      // The alias renames the run and, where the producer succeeded, the outcome — never the completion's own
      // decorations: `end` and `problems` stay what the run that produced the answer recorded, so an answer a
      // finalizer may not act on stays that way through the inheritance.
      return { ...outcome, runId: String(inheritingRun.values['run_name']), ...(producerSucceeded(outcome.outcome) ? { outcome: 'unchanged' as const } : {}) };
    });
    return [outcome, ...aliases].filter(result => options.runId === undefined || result.runId === options.runId);
  });
  return outcomes.sort((a, b) => a.unitId < b.unitId ? -1 : a.unitId > b.unitId ? 1 : a.generation - b.generation || (a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0));
}

/** Producer completion is an ordinary unit assertion, never a private draft read. */
export async function readProducerOutcomesIn(executor: SqlExecutor, options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number }, supplied?: { readonly runNodeId: number; readonly units: readonly AssertionRecord[] }): Promise<ProducerRunOutcome[]> {
  return await producerOutcomesOfIn(executor, await producerUnits(executor, options, supplied), options);
}

export async function readProducerOutcomes(database: FillStateSnapshotDatabase, options: { readonly runId?: string; readonly unitId?: string; readonly generation?: number }): Promise<ProducerRunOutcome[]> {
  return await database.transaction('snapshot', async (executor) => await readProducerOutcomesIn(executor, options));
}
