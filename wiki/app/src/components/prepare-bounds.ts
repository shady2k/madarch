/**
 * The two bounds a preparation names (ALX-3946): the tokens one run may spend and the retries each unit generation gets.
 * The form keeps them as a person typed them, and this reads that text: an empty field is the engine's own bound (no
 * limit, its own retries), and anything typed must be the whole number the engine takes.
 */

/**
 * The retries per unit generation the engine takes when a press names none: `DEFAULT_ORCHESTRATOR_LIMITS.retries` of
 * `src/fill/orchestrator.ts`. The wiki app does not import engine code, so the number stands here with that source.
 */
export const ENGINE_RETRIES = 2;

/** The bounds as the form holds them: what stands in each field. */
export interface BoundsText {
  readonly tokenCap: string;
  readonly retries: string;
}

/** The bounds as a press sends them, and the field whose text is not one. */
export interface Bounds {
  readonly tokenCap: number | null;
  readonly retries: number | null;
  readonly invalid: 'tokenCap' | 'retries' | null;
}

type Whole = { readonly kind: 'empty' } | { readonly kind: 'value'; readonly value: number } | { readonly kind: 'invalid' };

const whole = (text: string): Whole => {
  const trimmed = text.trim();
  if (trimmed === '') return { kind: 'empty' };
  // The digits are read one character at a time: this project parses no text with a regular expression (decision 0033).
  for (const char of trimmed) if (char < '0' || char > '9') return { kind: 'invalid' };
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? { kind: 'value', value } : { kind: 'invalid' };
};

/** Reads both fields: the limit must be positive, the retries may be 0, and an empty field is the engine's own bound. */
export function readBounds(text: BoundsText): Bounds {
  const cap = whole(text.tokenCap);
  const retries = whole(text.retries);
  const capValue = cap.kind === 'value' ? cap.value : null;
  const retriesValue = retries.kind === 'value' ? retries.value : null;
  if (cap.kind === 'invalid' || (capValue !== null && capValue < 1)) return { tokenCap: null, retries: null, invalid: 'tokenCap' };
  if (retries.kind === 'invalid') return { tokenCap: capValue, retries: null, invalid: 'retries' };
  return { tokenCap: capValue, retries: retriesValue, invalid: null };
}

/**
 * The retries a press names, or `undefined` when the engine's own number stands: a press that leaves the field at the
 * engine's default sends no `retries` at all, exactly as it did before the field existed (ALX-3946).
 */
export function retriesToSend(retries: number | null): number | undefined {
  return retries === null || retries === ENGINE_RETRIES ? undefined : retries;
}
