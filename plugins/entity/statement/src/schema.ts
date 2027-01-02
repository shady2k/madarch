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
  "adr",
  "external-system",
  "research",
  "note",
  "known-issue",
] as const;
const GROUNDED_IN_LABELS = {
  en: ["Grounded in", "Grounds"],
  ru: ["Основано на", "Обосновывает"],
} as const;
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
    page: { ...text, internal: true },
    name: text,
    section: nullable,
    fragmentField: { ...nullable, internal: true },
    fragmentStepId: { ...nullable, internal: true },
    fragmentId: { ...nullable, internal: true },
    fragmentDigest: { ...nullable, internal: true },
    fragmentRefs: { ...nullable, internal: true },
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
    exact: GROUNDED_IN_TARGETS.map((to) => ({
      relation: "grounded-in",
      to,
      labels: GROUNDED_IN_LABELS,
    })),
    out: ["grounded-in", "about"],
    in: ["verifies", "grounded-in", "has-statement"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "text", format: "markdown" }],
  },
  // A statement is evidence for a fragment, not a fragment that needs another statement.
  // The graph validates its grounded-in source or explicit owner approval.
} as const;
