/**
 * The codes the engine's refusals are recorded beside (ALX-3148, item 5). A unit's completion records the sentence a
 * refusal stood at, and that sentence is the engine's own: a closure nothing may run names the closure's hash, the
 * plugin's file and the recovery steps. A page reads the refusal's code, not the sentence, and words it in the
 * reader's language.
 *
 * The sentence is the only thing the run's durable record keeps, so the code is recognised from it here, once, the way
 * `engineEventOf` in this folder recognises the engine's own log messages: the phrases below are the refusals
 * `src/plugin/snapshot.ts` and `src/plugin/closure.ts` write, and a sentence naming none of them carries no code.
 */
import type { ClosureRefusal } from '../plugin/closure-refusal.js';

/** One refusal's code, with the phrases its sentence carries and no other refusal's does. */
const REFUSAL_PHRASES: readonly { readonly code: ClosureRefusal['code']; readonly phrases: readonly string[] }[] = [
  { code: 'needs-approval', phrases: ['is not one a madarch release carries'] },
  { code: 'closure-changed', phrases: ['changed after it was hashed', 'the copy of the closure hashes to'] },
  { code: 'closure-lock', phrases: ['exactly the closure the lock names'] },
  { code: 'interpreter-pin', phrases: ['build the plugin again for this interpreter'] },
];

/** The text as the comparison reads it: folded to lower case, with the two letters Unicode spells differently. */
function folded(text: string): string {
  return [...text].map((character) => character === 'ſ' ? 's' : character === 'K' ? 'k'
    : character >= 'A' && character <= 'Z' ? character.toLowerCase() : character).join('');
}

/**
 * The code the plugin protocol wraps around a unit it did not extract: `the unit x was not extracted (<code>): …`
 * (`src/fill/plugin-turns.ts`). The envelope is the protocol's own, so only a code it names counts; a sentence that quotes
 * `(needs-approval):` somewhere in its body — a document, a log, a note — carries no envelope and no code. And when the
 * envelope is there, its code is the authority: a failure this engine does not word is no closure refusal, whatever its
 * tail quotes. Undefined when the sentence has no envelope at all.
 */
const ENVELOPE = ' was not extracted (';

/** The code inside the protocol's envelope, or undefined when the sentence carries none. */
function envelopeCode(text: string): { readonly code: string } | undefined {
  const at = text.indexOf(ENVELOPE);
  if (at < 0) return undefined;
  const start = at + ENVELOPE.length;
  let end = start;
  while (end < text.length) {
    const character = text[end]!;
    if (!((character >= 'a' && character <= 'z') || character === '-')) break;
    end += 1;
  }
  // A marker with no code, or one the protocol does not close with `):`, is no envelope: nothing may be guessed from it.
  if (end === start || text[end] !== ')' || text[end + 1] !== ':') return undefined;
  return { code: text.slice(start, end) };
}

/**
 * The refusal a recorded sentence names, as its code, or undefined when the sentence is no refusal this engine writes.
 * A unit stopped by the plugin protocol carries its code in the envelope (`the unit x was not extracted (needs-approval):
 * …`), and that code is the authority: a known closure code is read as it stands, any other failure is no closure refusal
 * at all, and the phrases below are tried only for a record that carries no envelope (ALX-3448, item 2).
 */
export function refusalCodeOf(reason: string): string | undefined {
  const text = folded(reason);
  const envelope = envelopeCode(text);
  if (envelope !== undefined) {
    return REFUSAL_PHRASES.some((held) => held.code === envelope.code) ? envelope.code : undefined;
  }
  return REFUSAL_PHRASES.find((held) => held.phrases.some((phrase) => text.includes(phrase)))?.code;
}

/** A producer's completion as the answer states it: the refusal's code beside the sentence it was recorded with. */
export function refusalOf(reason: string | undefined): { readonly code: string } | undefined {
  if (reason === undefined) return undefined;
  const code = refusalCodeOf(reason);
  return code === undefined ? undefined : { code };
}
