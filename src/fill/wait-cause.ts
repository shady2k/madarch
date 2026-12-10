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

interface ParentProducerCause {
  readonly unitId: string;
  readonly generation: number;
  readonly outcome: string;
}

/** What a block or a skip of a unit waits on. */
export type BlockCause =
  | { readonly kind: 'producer'; readonly unitId: string; readonly generation?: number; readonly outcome: string }
  | { readonly kind: 'missing-parent'; readonly parentKind: string; readonly parentKinds?: readonly string[]; readonly producers: readonly ParentProducerCause[] }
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

const MISSING_PARENT = 'missing required parent ';

/** Store the evaluated parent role and producer generations in the existing block reason. */
export function missingParentReason(kinds: string | readonly string[], producers: readonly ParentProducerCause[] = []): string {
  return MISSING_PARENT + JSON.stringify({ parentKinds: typeof kinds === 'string' ? [kinds] : kinds, producers });
}

function isParentProducer(value: unknown): value is ParentProducerCause {
  if (value === null || typeof value !== 'object') return false;
  const { unitId, generation, outcome } = value as Partial<ParentProducerCause>;
  return typeof unitId === 'string' && unitId.length > 0
    && typeof generation === 'number' && Number.isSafeInteger(generation) && generation > 0
    && typeof outcome === 'string' && outcome.length > 0;
}

function missingParentCause(text: string): BlockCause {
  try {
    const value: unknown = JSON.parse(text);
    if (value === null || typeof value !== 'object') return { kind: 'other' };
    if ('parentKinds' in value && Array.isArray(value.parentKinds) && value.parentKinds.length > 0
      && value.parentKinds.every(kind => typeof kind === 'string' && kind.length > 0)
      && 'producers' in value && Array.isArray(value.producers) && value.producers.every(isParentProducer)) {
      const parentKinds: string[] = value.parentKinds;
      return { kind: 'missing-parent', parentKind: parentKinds[0]!,
        ...(parentKinds.length > 1 ? { parentKinds } : {}), producers: value.producers };
    }
    if ('parentKind' in value && typeof value.parentKind === 'string') {
      if (isParentProducer(value)) {
        const { parentKind, unitId, generation, outcome } = value;
        return { kind: 'missing-parent', parentKind, producers: [{ unitId, generation, outcome }] };
      }
      if (!('unitId' in value)) return { kind: 'missing-parent', parentKind: value.parentKind, producers: [] };
    }
  } catch { /* An unrecognized record retains the fallback. */ }
  return { kind: 'other' };
}

function legacyParentCause(text: string): BlockCause {
  if (!text.startsWith('"') || !text.endsWith('.')) return { kind: 'other' };
  let end = 1;
  while (end < text.length && text[end] !== '"') end += text[end] === '\\' ? 2 : 1;
  const missing = ' is missing';
  if (!text.startsWith(missing, end + 1)) return { kind: 'other' };
  const rest = text.slice(end + 1 + missing.length, -1);
  const producerList = '; producers: ';
  if (rest !== '' && !rest.startsWith(producerList)) return { kind: 'other' };
  try {
    const parentKind: string = JSON.parse(text.slice(0, end + 1));
    const producers: ParentProducerCause[] = [];
    for (const part of rest === '' ? [] : rest.slice(producerList.length).split(', ')) {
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

export function blockCauseOf(reason: string): BlockCause {
  if (reason.startsWith(MISSING_PARENT)) return missingParentCause(reason.slice(MISSING_PARENT.length));
  const legacy = 'Required parent ';
  if (reason.startsWith(legacy)) return legacyParentCause(reason.slice(legacy.length));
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
