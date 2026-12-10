/**
 * Why a unit waits is one sentence the fill writes and a reader resolves (ADR 0042, U1): the module is the single owner of
 * that sentence, so the page never reads a producer's outcome out of prose. The sentence names the generation the
 * dependency check read, and a sentence an older build wrote without one is still read.
 */
import { expect, test } from 'bun:test';
import { blockCauseOf, failedUnitSkipCause, missingParentReason, producerBlockReason, skipCauseOf } from '../src/fill/wait-cause.js';

test('a producer block names the unit, the generation it checked and the outcome it ended with', () => {
  const sentence = producerBlockReason('plugin-turns/agent:B', 2, 'abstained');
  expect(sentence).toBe('required producer plugin-turns/agent:B generation 2 did not complete successfully (abstained)');
  expect(blockCauseOf(sentence)).toEqual({ kind: 'producer', unitId: 'plugin-turns/agent:B', generation: 2, outcome: 'abstained' });
});

test('a missing parent records all evaluated producers and their generations', () => {
  const producers = [{ unitId: 'plugin-turns/a:A', generation: 2, outcome: 'abstained' }, { unitId: 'plugin-turns/b:A', generation: 3, outcome: 'empty' }];
  const reason = missingParentReason('A', producers);
  expect(blockCauseOf('Required parent "A" is missing; producers: plugin-turns/a:A generation 2 (abstained), plugin-turns/b:A generation 3 (empty).')).toEqual({ kind: 'missing-parent', parentKind: 'A', producers });
  expect(blockCauseOf(reason)).toEqual({ kind: 'missing-parent', parentKind: 'A', producers });
  expect(blockCauseOf(missingParentReason('A'))).toEqual({ kind: 'missing-parent', parentKind: 'A', producers: [] });
});

test('a block an older build wrote without a generation is still read, with the generation left unknown', () => {
  expect(blockCauseOf('required producer plugin-turns/agent:B did not complete successfully (failed)')).toEqual({
    kind: 'producer', unitId: 'plugin-turns/agent:B', outcome: 'failed',
  });
});

test('a barrier root is its own cause, with the generation it named and without one when it named none', () => {
  expect(blockCauseOf('required root seams/b generation 1 ended failed')).toEqual({ kind: 'root', unitId: 'seams/b', generation: 1 });
  expect(blockCauseOf('required root seams/b ended failed')).toEqual({ kind: 'root', unitId: 'seams/b' });
});

test('a failed child is a cause of its own, never a producer', () => {
  expect(blockCauseOf('child-blocked: plugin-turns/a (generation 1)')).toEqual({ kind: 'child', which: 'blocked' });
  expect(blockCauseOf('child-failed: plugin-turns/a (generation 1)')).toEqual({ kind: 'child', which: 'failed' });
  expect(blockCauseOf('the run ended partially')).toEqual({ kind: 'other' });
});

test('a skip names the failed unit and its generation, and any other reason stays a reason', () => {
  expect(failedUnitSkipCause('plugin-turns/agent:B', 1)).toBe('unit plugin-turns/agent:B generation 1 failed');
  expect(skipCauseOf('unit plugin-turns/agent:B generation 1 failed')).toEqual({ kind: 'failed-unit', unitId: 'plugin-turns/agent:B', generation: 1 });
  expect(skipCauseOf('unit plugin-turns/agent:B failed')).toEqual({ kind: 'failed-unit', unitId: 'plugin-turns/agent:B' });
  expect(skipCauseOf('the run ended partially')).toEqual({ kind: 'other' });
});

test('a sentence that names something else is no cause at all', () => {
  expect(blockCauseOf('required producer did not complete successfully (x)')).toEqual({ kind: 'other' });
  expect(blockCauseOf('required producer a generation two did not complete successfully (x)')).toEqual({ kind: 'other' });
  expect(blockCauseOf('unit  failed')).toEqual({ kind: 'other' });
});

test('a missing parent round-trips kind and producer names containing sentence markers', () => {
  const parentKind = 'A is missing';
  const producers = [{ unitId: 'plugin-turns/a:A is missing', generation: 2, outcome: 'empty' }];
  expect(blockCauseOf(missingParentReason(parentKind, producers))).toEqual({ kind: 'missing-parent', parentKind, producers });
});

test('a missing role preserves each declared alternative', () => {
  expect(blockCauseOf(missingParentReason(['A', 'C']))).toEqual({
    kind: 'missing-parent', parentKind: 'A', parentKinds: ['A', 'C'], producers: [],
  });
});
