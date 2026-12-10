/**
 * The codes the engine's refusals are recorded beside (ALX-3148, item 5). A unit's completion records the sentence a
 * refusal stood at, and that sentence is the engine's own: a closure nothing may run names the closure's hash, the
 * plugin's file and the approval it needs. A page reads the refusal's code, not the sentence, and words it in the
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
];

/** The text as the comparison reads it: folded to lower case, with the two letters Unicode spells differently. */
function folded(text: string): string {
  return [...text].map((character) => character === 'ſ' ? 's' : character === 'K' ? 'k'
    : character >= 'A' && character <= 'Z' ? character.toLowerCase() : character).join('');
}

/**
 * A code the plugin protocol wrapped in parentheses and a colon — `(needs-approval):` — as the sentence carries it, or
 * undefined when it wraps no code this engine names. The letters are read by hand: the engine parses no text with a
 * pattern.
 */
function wrappedCode(text: string): string | undefined {
  for (let at = text.indexOf('('); at >= 0; at = text.indexOf('(', at + 1)) {
    let end = at + 1;
    while (end < text.length) {
      const character = text[end]!;
      if (!((character >= 'a' && character <= 'z') || character === '-')) break;
      end += 1;
    }
    if (end === at + 1 || text[end] !== ')' || text[end + 1] !== ':') continue;
    const code = text.slice(at + 1, end);
    if (REFUSAL_PHRASES.some((held) => held.code === code)) return code;
  }
  return undefined;
}

/**
 * The refusal a recorded sentence names, as its code, or undefined when the sentence is no refusal this engine writes.
 * A unit stopped by the plugin protocol wraps the refusal with its code in parentheses (`the unit x was not extracted
 * (needs-approval): …`), and that code is read as it stands before the phrases are tried.
 */
export function refusalCodeOf(reason: string): string | undefined {
  const text = folded(reason);
  const wrapped = wrappedCode(text);
  if (wrapped !== undefined) return wrapped;
  return REFUSAL_PHRASES.find((held) => held.phrases.some((phrase) => text.includes(phrase)))?.code;
}

/** A producer's completion as the answer states it: the refusal's code beside the sentence it was recorded with. */
export function refusalOf(reason: string | undefined): { readonly code: string } | undefined {
  if (reason === undefined) return undefined;
  const code = refusalCodeOf(reason);
  return code === undefined ? undefined : { code };
}
