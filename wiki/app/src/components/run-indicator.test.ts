/**
 * The sidebar's «+K» (ALX-3148, item 7): the number is what the live fill has written of a kind, in the run's own distinct
 * entities — never the engine's units a plugin has left to work, which a reader reads as a count of entities and which
 * does not move.
 */
import { describe, expect, test } from 'bun:test';
import { grownByKind } from './run-indicator.js';
import type { FillRunDetail } from './command.js';

/** A live run as the answer carries it: its kinds' units and what it wrote of each kind. */
function run(over: { readonly total?: number; readonly done?: number; readonly totals?: FillRunDetail['entityTotals'] }): FillRunDetail {
  return {
    runId: 'fill-run-1', state: 'running', phase: 'running', final: false,
    startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), finishedAt: null,
    elapsedMs: 1000, remainingMs: null, selected: null, order: null, vertex: null,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: over.done ?? 0, total: over.total ?? 2, state: 'running', phase: 'running' }],
    units: [], events: [], records: 0, publishedUnits: over.done ?? 0, agentUsage: null,
    entityTotals: over.totals ?? [],
  } as unknown as FillRunDetail;
}

describe('the sidebar states what the fill wrote, per kind', () => {
  test('a kind with ten new entities of the run states ten', () => {
    expect(grownByKind(run({ totals: [{ kind: 'demo.alpha', created: 10, updated: 0 }] }))).toEqual({ 'demo.alpha': 10 });
  });

  test('a kind with nothing written of it states nothing, whatever its units say', () => {
    // Two units left to work and no entity written: the old count would have said «+2», and the fill wrote nothing yet.
    expect(grownByKind(run({ total: 2, done: 0, totals: [] }))).toEqual({});
    expect(grownByKind(run({ total: 2, done: 0, totals: [{ kind: 'demo.alpha', created: 0, updated: 3 }] }))).toEqual({});
  });

  test('a kind the run updated but did not grow states nothing: an update is no new entity', () => {
    expect(grownByKind(run({ totals: [{ kind: 'demo.alpha', created: 0, updated: 4 }] }))).toEqual({});
  });

  test('no live run states nothing', () => {
    expect(grownByKind(null)).toBeUndefined();
  });
});
