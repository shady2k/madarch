import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

const REFERENCE_TARGETS = [
  "handoff",
  "task",
  "adr",
  "document",
  "pull-request",
  "commit",
  "file",
  "note",
  "open-question",
  "requirement",
  "feature",
  "defect",
  "incident",
  "risk",
  "technical-debt",
] as const;

export const schema = {
  dag: "root",
  prefix: "handoff",
  sources: [internalEntityCatalogSource],
  catalogId: "local.handoff",
  kind: "doc.handoff",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "title",
  summaryField: "summary",
  fields: {
    title: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    fromSession: {
      type: "text",
      nullable: true,
    },
    toSession: {
      type: "text",
      nullable: true,
    },
    nextAction: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["title"],
  relations: {
    acyclic: ["partOf"],
    exact: REFERENCE_TARGETS.map(
      (to) =>
        ({
          relation: "references",
          to,
          labels: { en: ["References", "Referenced by"], ru: ["Ссылается на", "Упоминается в"] },
        }) as const,
    ),
    out: ["references", "partOf", "dependsOn"],
    in: ["documents", "references"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "nextAction", format: "markdown" },
    ],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
      { field: "nextAction", kind: "field" },
    ],
  },
} as const;
