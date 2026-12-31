function identity<const Key extends string>(...keys: Key[]): Readonly<Record<Key, Key>> {
  return Object.fromEntries(keys.map((key) => [key, key])) as Record<Key, Key>;
}
function operations<const Prefix extends string, const Key extends string>(prefix: Prefix, ...keys: Key[]) {
  return Object.fromEntries(keys.map((key) => [key, `${prefix}.${key}`])) as Readonly<{
    [Name in Key]: `${Prefix}.${Name}`;
  }>;
}
export const glossary = {
  pageId: "glossary",
  createHintKey: "create-hint",
  operations: operations("glossary-term", "list", "schema", "get", "create"),
} as const;

export const relations = {
  operations: { nodes: "graph.nodes" },
} as const;

export const evidencePanel = {
  operations: { ...operations("statement", "page", "dependents"), get: "statement.details", excerpt: "source.excerpt" },
  relation: { id: "grounded-in", direction: "forward" },
  fields: {
    ...identity("page", "name", "section", "text", "staleReason"),
    ...identity("acceptance", "freshness", "availability", "support"),
    ...identity("language", "version", "author"),
  },
  excerptFields: identity("path", "content", "lines", "commitSha"),
  localeOperation: "statement.list",
  section: "overview",
  markers: identity("proposed", "stale", "missing", "unknown"),
} as const;
