/**
 * Why a unit waits is one sentence the fill writes and a reader resolves (ADR 0042, U1): the modules below are the single
 * owner of that sentence, so the page never reads a producer's outcome out of prose, and a block that names no producer is
 * still told apart from one that does.
 */
import { expect, test } from 'bun:test';
import { blockCauseOf, failedUnitSkipCause, producerBlockReason, skipCauseOf } from '../src/fill/wait-cause.js';

test('a producer block names the unit and the outcome it ended with', () => {
  const sentence = producerBlockReason('plugin-turns/agent:B', 'abstained');
  expect(sentence).toBe('required producer plugin-turns/agent:B did not complete successfully (abstained)');
  expect(blockCauseOf(sentence)).toEqual({ kind: 'producer', unitId: 'plugin-turns/agent:B', outcome: 'abstained' });
});

test('a barrier root and a failed child are their own causes, never a producer', () => {
  expect(blockCauseOf('required root seams/b generation 1 ended failed')).toEqual({ kind: 'root', unitId: 'seams/b' });
  expect(blockCauseOf('child-blocked: plugin-turns/a (generation 1)')).toEqual({ kind: 'child', which: 'blocked' });
  expect(blockCauseOf('child-failed: plugin-turns/a (generation 1)')).toEqual({ kind: 'child', which: 'failed' });
  expect(blockCauseOf('the run ended partially')).toEqual({ kind: 'other' });
});

test('a skip names the failed unit, and any other reason stays a reason', () => {
  expect(failedUnitSkipCause('plugin-turns/agent:B')).toBe('unit plugin-turns/agent:B failed');
  expect(skipCauseOf('unit plugin-turns/agent:B failed')).toEqual({ kind: 'failed-unit', unitId: 'plugin-turns/agent:B' });
  expect(skipCauseOf('the run ended partially')).toEqual({ kind: 'other' });
});
