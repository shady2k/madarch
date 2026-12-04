import type { PageComposition } from './compose.js';

export function sectionPageVariables(composition: PageComposition, id: string, after: string | null): Record<string, unknown> {
  const cursor = `${id}_after`;
  if (!composition.variableNames?.includes(cursor)) {
    throw new Error(`${import.meta.path}:6: section "${id}" does not bind its continuation cursor`);
  }
  return { ...composition.variables, [cursor]: after };
}

/** A projection is ready after its last cursor. A repeated or missing cursor is a failed read. */
export async function collectProjection(read: (after: string | null) => Promise<unknown>): Promise<unknown[]> {
  const edges: unknown[] = [];
  const seen = new Set<string>();
  let after: string | null = null;
  for (;;) {
    const page = await read(after) as {
      readonly edges?: readonly unknown[];
      readonly pageInfo?: { readonly hasNextPage?: boolean; readonly endCursor?: string | null };
    } | null | undefined;
    if (!Array.isArray(page?.edges) || typeof page.pageInfo?.hasNextPage !== 'boolean') {
      throw new Error(`${import.meta.path}:21: a relation projection did not answer a page of rows and pageInfo`);
    }
    for (const edge of page.edges) edges.push(edge);
    if (!page.pageInfo.hasNextPage) return edges;
    const cursor = page.pageInfo.endCursor;
    if (typeof cursor !== 'string' || cursor === '' || seen.has(cursor)) {
      throw new Error(`${import.meta.path}:27: a relation projection answered a missing or repeated continuation cursor`);
    }
    seen.add(cursor);
    after = cursor;
  }
}
