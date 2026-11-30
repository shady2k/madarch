/**
 * A running fill's progress is read from its own units in the graph (ALX-2182): a status poll reads no byte of the
 * run's raw trace, so a machine's retention may expire the trace of a finished run and a poll costs one bounded read of
 * the units the run holds — inside the snapshot the poll already takes. The counts are of units, in the state each
 * ended, never of events.
 */
import { describe, expect, test } from 'bun:test';
import { fillProgressOfUnits } from '../src/knowledge/fill-progress.js';
import type { UnitRecord } from '../src/graph/fill-state.js';

let at = 0;
function unit(stageId: string, unitId: string, state: UnitRecord['state'], updatedAt?: number): UnitRecord {
  at += 1;
  return {
    unitId, product: 'shop', runId: 'run-1', stageId, scopeKey: unitId, generation: 1, state,
    inputsDigest: 'digest',
    context: { generation: 1, attempt: 1, fence: 1, retriesLeft: 1, retryAt: null, replacedBy: null },
    publishedAt: state === 'published' ? at : null, staleAt: null, updatedAt: updatedAt ?? at,
  };
}

describe('the progress a run\'s units state', () => {
  test('units are counted per stage, in the state each stands in', () => {
    const progress = fillProgressOfUnits([
      unit('repository-tree', 'file:a.ts', 'published'),
      unit('repository-tree', 'file:b.ts', 'running'),
      unit('repository-tree', 'file:c.ts', 'failed'),
      unit('code-points', 'file:d.ts', 'blocked'),
      unit('code-points', 'file:e.ts', 'published'),
    ]);
    expect(progress.units).toBe(5);
    expect(progress.planned).toBe(5);
    expect(progress.published).toBe(2);
    expect(progress.failed).toBe(1);
    expect(progress.blocked).toBe(1);
    expect(progress.stages).toEqual({
      'code-points': { planned: 2, published: 1, failed: 0, blocked: 1 },
      'repository-tree': { planned: 3, published: 1, failed: 1, blocked: 0 },
    });
    expect(progress.last).toBe('unit file:e.ts (published)');
  });

  test('stages are ordered by code point, the last unit is the newest, and no unit states nothing', () => {
    expect(fillProgressOfUnits([])).toEqual({ units: 0, planned: 0, published: 0, failed: 0, blocked: 0, stages: {}, last: null });
    const progress = fillProgressOfUnits([
      unit('b-stage', 'unit:2', 'planned', 30),
      unit('a-stage', 'unit:1', 'failed', 10),
      unit('B-stage', 'unit:3', 'planned', 20),
    ]);
    expect(Object.keys(progress.stages)).toEqual(['B-stage', 'a-stage', 'b-stage']);
    expect(progress.last).toBe('unit unit:2 (planned)');
    expect(progress.failed).toBe(1);
  });
});
