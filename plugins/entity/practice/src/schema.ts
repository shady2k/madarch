import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "practice",
  sources: ["agilealliance.retrospective"],
  catalogId: "local.practice",
  kind: "doc.practice",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "PRAC",
  titleField: "title",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    scope: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["enforcedBy", "refines", "dependsOn"],
    in: ["documents", "refines", "uses"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "scope", format: "markdown" },
    ],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
      { field: "scope", kind: "field" },
    ],
  },
} as const;
