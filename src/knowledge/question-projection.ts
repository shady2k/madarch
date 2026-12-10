/**
 * The question kind and its own field names, as the product binds them (ALX-3472): a question an agent opens through
 * `open_question` and a question the loop writes from a Markdown file are the same kind, and no engine module names a
 * field of them on its own. This module reads the manifest's semantic binding alone, so a reader that only links a
 * question pays for no store (the leaf of the import graph beside `file-text-kind.ts`).
 */
import type { KindsManifest } from '../product/manifest/kinds.js';
import { SYSTEM_QUESTION } from '../graph/system-contract.js';

export interface QuestionProjection {
  /** The graph kind the questions are vertices of. */
  readonly kind: string;
  /** The field the agent's own words are written in. */
  readonly text: string;
  /** The field a person's answer is written in; absent where the manifest binds none. */
  readonly answer?: string;
  /** The field of the product-relative file a question of the loop's own is written from; absent where none is bound. */
  readonly file?: string;
  /** The edge that names what the question is about; absent where the manifest binds none. */
  readonly about?: string;
}

/** The product's question binding, or undefined when its manifest declares none: the page then names no question. */
export function questionProjection(manifest: Pick<KindsManifest, 'file' | 'semanticBindings'>): QuestionProjection | undefined {
  // The role is the engine's own kind name, so no module spells the product's word for it (the architecture's no-product-data).
  const binding = manifest.semanticBindings?.get(SYSTEM_QUESTION);
  const text = binding?.fields['questionText'];
  if (binding === undefined || text === undefined) return undefined;
  const answer = binding.fields['answerText'];
  const file = binding.fields['file'];
  const about = binding.edges?.['about']?.kind;
  return {
    kind: binding.kind, text,
    ...(answer === undefined ? {} : { answer }),
    ...(file === undefined ? {} : { file }),
    ...(about === undefined ? {} : { about }),
  };
}
