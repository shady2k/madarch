/**
 * The five semantic facets shared by a badge and a navigation count (v4 · Madarch). Their names are design-token
 * names. The attention facet uses the risk color tokens.
 */
export const FACET_CLASSES = {
  arch: 'border border-[var(--facet-arch-line)] bg-[var(--facet-arch-soft)] text-[var(--facet-arch)]',
  code: 'border border-[var(--facet-code-line)] bg-[var(--facet-code-soft)] text-[var(--facet-code)]',
  proc: 'border border-[var(--facet-proc-line)] bg-[var(--facet-proc-soft)] text-[var(--facet-proc)]',
  key: 'border border-[var(--facet-key-line)] bg-[var(--facet-key-soft)] text-[var(--facet-key)]',
  attention: 'border border-[var(--facet-risk-line)] bg-[var(--facet-risk-soft)] text-[var(--facet-risk)]',
} as const;

export type Facet = keyof typeof FACET_CLASSES;

/** Manifest purposes and group roots with a matching facet. Product-defined names use the neutral count. */
const FACET_GROUPS: Readonly<Record<string, Facet>> = {
  architecture: 'arch', structure: 'arch', code: 'code', data: 'code',
  operations: 'proc', delivery: 'proc', history: 'proc',
  strategy: 'key', understand: 'key', requirements: 'key',
  quality: 'attention', security: 'attention', privacy: 'attention', resilience: 'attention',
};

/** The facet of a group or purpose name, when the manifest's vocabulary names one. */
export function facetForGroup(name: string | null | undefined): Facet | undefined {
  return name == null || name === '' ? undefined : FACET_GROUPS[name.split('.')[0] ?? ''];
}

/** The reader's word for one facet, from the interface's catalogue. */
export function facetWord(facet: Facet, translate: (key: string) => string): string {
  switch (facet) {
    case 'arch': return translate('knowledge.facets.arch');
    case 'code': return translate('knowledge.facets.code');
    case 'proc': return translate('knowledge.facets.proc');
    case 'key': return translate('knowledge.facets.key');
    case 'attention': return translate('knowledge.facets.attention');
  }
}
