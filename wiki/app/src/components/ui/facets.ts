/**
 * The five semantic facets shared by a badge and a navigation count (v4 · Madarch). Their names are design-token
 * names, not catalogue data; the attention facet paints the existing risk tokens.
 */
export const FACET_CLASSES = {
  arch: 'border border-[var(--facet-arch-line)] bg-[var(--facet-arch-soft)] text-[var(--facet-arch)]',
  code: 'border border-[var(--facet-code-line)] bg-[var(--facet-code-soft)] text-[var(--facet-code)]',
  proc: 'border border-[var(--facet-proc-line)] bg-[var(--facet-proc-soft)] text-[var(--facet-proc)]',
  key: 'border border-[var(--facet-key-line)] bg-[var(--facet-key-soft)] text-[var(--facet-key)]',
  attention: 'border border-[var(--facet-risk-line)] bg-[var(--facet-risk-soft)] text-[var(--facet-risk)]',
} as const;

export type Facet = keyof typeof FACET_CLASSES;
