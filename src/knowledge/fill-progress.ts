/**
 * What a running fill has done so far, read from the run's own units in the graph (decision 0039, items 8–11 and 33;
 * ALX-2182): a status poll reads **no byte** of the run's raw trace, so a machine's retention may expire the traces of
 * a finished run while the poll keeps answering, and a poll costs no more than the fill state it already reads — the
 * units are read in the same snapshot the poll's run record comes from, and an unchanged poll reads nothing at all.
 *
 * The units are the run's durable state: each generation the run planned, the stage it belongs to and the state it
 * stands in. The fold below states the same counts the trace fold stated — per stage, and the last unit the run moved —
 * and never invents a count the graph does not hold. The trace stays the detailed diagnostic record an engineer asks
 * for by name (`src/obs/progress.ts`).
 */
import type { UnitRecord } from '../graph/fill-state.js';
import { byCodePoint } from '../model/order.js';
import type { FillProgressView } from './model.js';

/** One stage's counts, by the units the run holds in it. */
interface StageTally {
  planned: number;
  published: number;
  failed: number;
  blocked: number;
}

function tallyOf(stages: Map<string, StageTally>, stage: string): StageTally {
  const held = stages.get(stage) ?? { planned: 0, published: 0, failed: 0, blocked: 0 };
  stages.set(stage, held);
  return held;
}

/**
 * The progress a run's units state: how many it holds and how they stand, per stage, and the last unit it moved. A
 * generation the run replaced is not among them — the caller reads the run's current generations — so a retried unit
 * counts once, in the state it ended.
 */
export function fillProgressOfUnits(units: readonly UnitRecord[]): FillProgressView {
  const stages = new Map<string, StageTally>();
  let published = 0;
  let failed = 0;
  let blocked = 0;
  let last: { at: number; unitId: string; state: string } | undefined;
  for (const unit of units) {
    const tally = tallyOf(stages, unit.stageId);
    tally.planned += 1;
    if (unit.state === 'published') { tally.published += 1; published += 1; }
    if (unit.state === 'failed') { tally.failed += 1; failed += 1; }
    if (unit.state === 'blocked') { tally.blocked += 1; blocked += 1; }
    if (last === undefined || unit.updatedAt > last.at || (unit.updatedAt === last.at && byCodePoint(unit.unitId, last.unitId) > 0)) {
      last = { at: unit.updatedAt, unitId: unit.unitId, state: unit.state };
    }
  }
  const view: Record<string, StageTally> = {};
  for (const stage of [...stages.keys()].sort(byCodePoint)) view[stage] = { ...stages.get(stage)! };
  return {
    units: units.length,
    planned: units.length,
    published,
    failed,
    blocked,
    stages: view,
    last: last === undefined ? null : `unit ${last.unitId} (${last.state})`,
  };
}
