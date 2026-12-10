/**
 * Why a unit waits, in the words the fill records and a reader resolves (ADR 0042, U1).
 *
 * A block or a skip is one sentence in the graph and nothing more. The sentence names the producer that did not answer,
 * the root a barrier waits on, or the child that failed — and, where the fill knows it, the generation it checked, so a
 * reader never confuses the tested generation with a later one the run went on to produce. The writer and the reader
 * share this one module: the fill writes the sentence through it, and the projection resolves it into the unit a
 * completion belongs to, so the visible words come from that unit's persisted completion (`outcome`, `end`, `reason`)
 * and never from the prose. A sentence an older build wrote without a generation is still read, and its reader falls
 * back to what the run holds.
 */

/** What a block or a skip of a unit waits on, as its recorded sentence names it. */
export type BlockCause =
  | { readonly kind: 'producer'; readonly unitId: string; readonly generation?: number; readonly outcome: string }
  | { readonly kind: 'missing-parent'; readonly parentKind: string; readonly producers: readonly { readonly unitId: string; readonly generation: number; readonly outcome: string }[] }
  | { readonly kind: 'root'; readonly unitId: string; readonly generation?: number }
  | { readonly kind: 'child'; readonly which: 'blocked' | 'failed' }
  | { readonly kind: 'other' };

const PRODUCER = 'required producer ';
const PRODUCER_THEN = ' did not complete successfully (';
const ROOT = 'required root ';
const GENERATION = ' generation ';
const CHILD_BLOCKED = 'child-blocked: ';
const CHILD_FAILED = 'child-failed: ';
const SKIP = 'unit ';
const SKIP_THEN = ' failed';

/** A unit id is one word of the sentence: the stage's path and the plan's unit id, with no whitespace of its own. */
function isUnitId(text: string): boolean {
  if (text === '') return false;
  for (const character of text) if (character.trim() === '') return false;
  return true;
}

/** A recorded generation is a run of decimal digits, and nothing else. */
function generationOf(text: string): number | undefined {
  if (text === '') return undefined;
  for (const character of text) if (!(character >= '0' && character <= '9')) return undefined;
  const held = Number(text);
  return Number.isSafeInteger(held) && held > 0 ? held : undefined;
}

/** `<unit>` or `<unit> generation <n>`: the whole phrase, as a producer or a skip sentence ends with it. */
function unitAndGeneration(text: string): { readonly unitId: string; readonly generation?: number } | undefined {
  const then = text.lastIndexOf(GENERATION);
  if (then < 0) return isUnitId(text) ? { unitId: text } : undefined;
  const unitId = text.slice(0, then);
  const generation = generationOf(text.slice(then + GENERATION.length));
  return generation === undefined || !isUnitId(unitId) ? undefined : { unitId, generation };
}

/** The sentence a dependant's block records when the producer it needs did not finish (see `blockCauseOf`). */
export function producerBlockReason(unitId: string, generation: number, outcome: string): string {
  return `${PRODUCER}${unitId}${GENERATION}${String(generation)}${PRODUCER_THEN}${outcome})`;
}

/** A barrier's block: `<unit> generation <n>` and then whatever the readiness said. */
function rootCause(reason: string): BlockCause {
  const rest = reason.slice(ROOT.length);
  const space = rest.indexOf(' ');
  if (space <= 0) return { kind: 'other' };
  const unitId = rest.slice(0, space);
  if (!isUnitId(unitId) || !rest.startsWith(GENERATION.slice(1), space + 1)) return { kind: 'root', unitId };
  const after = rest.slice(space + GENERATION.length);
  let end = 0;
  while (end < after.length && after[end]! >= '0' && after[end]! <= '9') end += 1;
  const generation = generationOf(after.slice(0, end));
  return generation === undefined ? { kind: 'root', unitId } : { kind: 'root', unitId, generation };
}

/** Which unit a recorded block sentence waits on — the producer a completion belongs to, a barrier's root, a child, or none. */
export function missingParentReason(parentKind: string, producers: readonly { unitId: string; generation: number; outcome: string }[] = []): string {
  const details = producers.map(p => `${p.unitId} generation ${p.generation} (${p.outcome})`).join(', ');
  return `Required parent ${JSON.stringify(parentKind)} is missing${details ? `; producers: ${details}` : ''}.`;
}

export function blockCauseOf(reason: string): BlockCause {
  if (reason.startsWith('Required parent ') && reason.endsWith('.')) {
    const text = reason.slice('Required parent '.length, -1);
    const marker = ' is missing';
    const end = text.indexOf(marker);
    if (end > 0) try {
      const parentKind: unknown = JSON.parse(text.slice(0, end));
      const rest = text.slice(end + marker.length);
      if (typeof parentKind !== 'string' || (rest !== '' && !rest.startsWith('; producers: '))) return { kind: 'other' };
      const producers: { unitId: string; generation: number; outcome: string }[] = [];
      for (const part of rest === '' ? [] : rest.slice('; producers: '.length).split(', ')) {
        const outcomeAt = part.lastIndexOf(' (');
        if (outcomeAt < 0 || !part.endsWith(')')) return { kind: 'other' };
        const named = unitAndGeneration(part.slice(0, outcomeAt));
        const outcome = part.slice(outcomeAt + 2, -1);
        if (named?.generation === undefined || outcome === '') return { kind: 'other' };
        producers.push({ unitId: named.unitId, generation: named.generation, outcome });
      }
      return { kind: 'missing-parent', parentKind, producers };
    } catch { return { kind: 'other' }; }
  }
  if (reason.startsWith('missing required parent ')) {
    try {
      const value: unknown = JSON.parse(reason.slice('missing required parent '.length));
      if (value !== null && typeof value === 'object' && 'parentKind' in value && typeof value.parentKind === 'string') {
        const v = value as { parentKind: string; unitId?: unknown; generation?: unknown; outcome?: unknown };
        if (v.unitId === undefined) return { kind: 'missing-parent', parentKind: v.parentKind, producers: [] };
        if (typeof v.unitId === 'string' && typeof v.generation === 'number' && Number.isSafeInteger(v.generation) && v.generation > 0 && typeof v.outcome === 'string') return { kind: 'missing-parent', parentKind: v.parentKind, producers: [{ unitId: v.unitId, generation: v.generation, outcome: v.outcome }] };
      }
    } catch { /* Historical or malformed reasons retain the fallback. */ }
    return { kind: 'other' };
  }
  if (reason.startsWith(PRODUCER) && reason.endsWith(')')) {
    const then = reason.indexOf(PRODUCER_THEN, PRODUCER.length);
    if (then > PRODUCER.length) {
      const named = unitAndGeneration(reason.slice(PRODUCER.length, then));
      const outcome = reason.slice(then + PRODUCER_THEN.length, -1);
      if (named !== undefined && outcome !== '' && !outcome.includes('(') && !outcome.includes(')')) {
        return { kind: 'producer', unitId: named.unitId, ...(named.generation === undefined ? {} : { generation: named.generation }), outcome };
      }
    }
  }
  if (reason.startsWith(ROOT)) return rootCause(reason);
  if (reason.startsWith(CHILD_BLOCKED)) return { kind: 'child', which: 'blocked' };
  if (reason.startsWith(CHILD_FAILED)) return { kind: 'child', which: 'failed' };
  return { kind: 'other' };
}

/** The sentence a skip records when a failed unit is why the run left this unit unstarted (see `skipCauseOf`). */
export function failedUnitSkipCause(unitId: string, generation: number): string {
  return `${SKIP}${unitId}${GENERATION}${String(generation)}${SKIP_THEN}`;
}

/** The unit a recorded skip sentence names as failed, and the generation when the sentence recorded one. */
export function skipCauseOf(cause: string): { readonly kind: 'failed-unit'; readonly unitId: string; readonly generation?: number } | { readonly kind: 'other' } {
  if (!cause.startsWith(SKIP) || !cause.endsWith(SKIP_THEN)) return { kind: 'other' };
  const named = unitAndGeneration(cause.slice(SKIP.length, -SKIP_THEN.length));
  if (named === undefined) return { kind: 'other' };
  return { kind: 'failed-unit', unitId: named.unitId, ...(named.generation === undefined ? {} : { generation: named.generation }) };
}
