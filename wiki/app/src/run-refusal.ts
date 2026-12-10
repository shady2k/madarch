/**
 * The refusals a run's own record encodes (ALX-3148, item 5). The engine records the code of a refusal beside the
 * sentence it refused with (`src/plugin/closure-refusal.ts`, read into the run's answer by `src/knowledge/refusal-code.ts`),
 * and a page words that code in the reader's language instead of handing over the engine's sentence, which names a local
 * path and the closure's 64-character hash. A code no locale covers words nothing, and the sentence keeps its place —
 * a page never invents words for a refusal it does not know.
 */
import type { TFunction } from 'i18next';

/** The reader's words for a refusal's code, or undefined when the page has none for it. */
export function runRefusalWords(code: string | undefined, t: TFunction): string | undefined {
  if (code === undefined || code === '') return undefined;
  const words = t(`knowledge.fillRun.refusal.${code}`, { defaultValue: '' });
  return typeof words === 'string' && words !== '' ? words : undefined;
}
