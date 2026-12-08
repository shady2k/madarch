/**
 * Why a unit waits, in the words the fill records and a reader resolves (ADR 0042, U1).
 *
 * A block or a skip is one sentence in the graph and nothing more. The sentence names the producer that did not answer,
 * the root a barrier waits on, or the child that failed. The writer and the reader share this one module, so a reader
 * never guesses from prose it does not own: it resolves the sentence into the unit a completion belongs to, and the
 * visible words come from that unit's persisted completion (`outcome`, `end`, `reason`), not from the sentence.
 */

/** What a block or a skip of a unit waits on, as its recorded sentence names it. */
export type BlockCause =
  | { readonly kind: 'producer'; readonly unitId: string; readonly outcome: string }
  | { readonly kind: 'root'; readonly unitId: string }
  | { readonly kind: 'child'; readonly which: 'blocked' | 'failed' }
  | { readonly kind: 'other' };

const PRODUCER = 'required producer ';
const PRODUCER_THEN = ' did not complete successfully (';
const ROOT = 'required root ';
const ROOT_THEN = ' generation ';
const CHILD_BLOCKED = 'child-blocked: ';
const CHILD_FAILED = 'child-failed: ';
const SKIP = 'unit ';
const SKIP_THEN = ' failed';

/** The sentence a dependant's block records when the producer it needs did not finish (see `blockCauseOf`). */
export function producerBlockReason(unitId: string, outcome: string): string {
  return `${PRODUCER}${unitId}${PRODUCER_THEN}${outcome})`;
}

/** A unit id is one word of the sentence: the stage's path and the plan's unit id, with no whitespace of its own. */
function isUnitId(text: string): boolean {
  if (text === '') return false;
  for (const character of text) if (character.trim() === '') return false;
  return true;
}

/** Which unit a recorded block sentence waits on — the producer a completion belongs to, a barrier's root, a child, or none. */
export function blockCauseOf(reason: string): BlockCause {
  if (reason.startsWith(PRODUCER) && reason.endsWith(')')) {
    const then = reason.indexOf(PRODUCER_THEN, PRODUCER.length);
    if (then > PRODUCER.length) {
      const unitId = reason.slice(PRODUCER.length, then);
      const outcome = reason.slice(then + PRODUCER_THEN.length, -1);
      if (isUnitId(unitId) && outcome !== '' && !outcome.includes('(') && !outcome.includes(')')) return { kind: 'producer', unitId, outcome };
    }
  }
  if (reason.startsWith(ROOT)) {
    const then = reason.indexOf(ROOT_THEN, ROOT.length);
    if (then > ROOT.length) {
      const unitId = reason.slice(ROOT.length, then);
      if (isUnitId(unitId)) return { kind: 'root', unitId };
    }
  }
  if (reason.startsWith(CHILD_BLOCKED)) return { kind: 'child', which: 'blocked' };
  if (reason.startsWith(CHILD_FAILED)) return { kind: 'child', which: 'failed' };
  return { kind: 'other' };
}

/** The sentence a skip records when a failed unit is why the run left this unit unstarted (see `skipCauseOf`). */
export function failedUnitSkipCause(unitId: string): string {
  return `${SKIP}${unitId}${SKIP_THEN}`;
}

/** The unit a recorded skip sentence names as failed, or nothing where the skip states another reason. */
export function skipCauseOf(cause: string): { readonly kind: 'failed-unit'; readonly unitId: string } | { readonly kind: 'other' } {
  if (!cause.startsWith(SKIP) || !cause.endsWith(SKIP_THEN)) return { kind: 'other' };
  const unitId = cause.slice(SKIP.length, -SKIP_THEN.length);
  return isUnitId(unitId) ? { kind: 'failed-unit', unitId } : { kind: 'other' };
}
