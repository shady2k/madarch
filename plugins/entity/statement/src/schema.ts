import { locales, t } from "./messages.ts";
const text = { type: "text" } as const;
const nullable = { ...text, nullable: true } as const;
const choices = <const T extends readonly string[]>(...values: T) => ({ type: "value-set-value", values }) as const;
export const availability = choices("available", "changed", "unavailable", "missing");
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
    endpoints: {
      verifies: [
        ["acceptance-criterion", "requirement", "test-case"],
        [
          "requirement",
          "use-case",
          "rule",
          "statement",
          "adr",
          "task",
          "milestone",
          "component",
          "contract",
          "api-operation",
          "service",
          "module",
          "user-story",
          "hypothesis",
        ],
      ],
    },
    out: ["grounded-in", "about"],
    in: ["verifies", "grounded-in", "has-statement"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "text", format: "markdown" }],
  },
  grounding: {
    blocks: [
      { field: "text", kind: "field" },
    ],
  },
} as const;
