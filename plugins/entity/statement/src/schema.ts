import { locales, t } from "./messages.ts";
const text = { type: "text" } as const;
const nullable = { ...text, nullable: true } as const;
const choices = <const T extends readonly string[]>(...values: T) => ({ type: "value-set-value", values }) as const;
export const availability = choices("available", "changed", "unavailable", "missing");
export const GROUNDED_IN_TARGETS = [
  "quote",
  "document",
  "file",
  "symbol",
  "commit",
  "test-result",
  "statement",
] as const;
export const schema = {
  dag: "root",
  prefix: "statement",
  sources: ["w3c.prov-o.2013"],
  catalogId: "local.statement",
  kind: "doc.statement",
  title: t("title"),
  menu: t("menu"),
  locales,
  summaryField: "text",
  titleField: "name",
  fields: {
    page: text,
    name: text,
    section: nullable,
    fragmentField: nullable,
    fragmentStepId: nullable,
    fragmentId: nullable,
    fragmentDigest: nullable,
    fragmentRefs: nullable,
    order: { type: "integer" },
    text,
    language: text,
    author: text,
    authorKind: choices("agent", "person"),
    availability,
    support: choices("supported", "unsupported", "unknown", "unverified", "orphan"),
    acceptance: choices("proposed", "accepted", "rejected", "needs-review"),
    freshness: choices("fresh", "stale"),
    staleReason: nullable,
  },
  key: ["name"],
  deletable: true,
  stampsRelationEvidence: true,
  relations: {
    out: ["grounded-in", "about"],
    in: ["verifies", "grounded-in", "has-statement"],
    endpoints: {
      "grounded-in": [["statement"], GROUNDED_IN_TARGETS],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "text", format: "markdown" }],
  },
  // A statement is evidence for a fragment, not a fragment that needs another statement.
  // The graph validates its grounded-in source or explicit owner approval.
} as const;
