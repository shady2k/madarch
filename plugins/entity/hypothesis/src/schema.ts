import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  sources: ["scrum.guide.2020"],
  prefix: "hypothesis",
  catalogId: "local.hypothesis",
  kind: "doc.hypothesis",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "HYP",
  titleField: "title",
  summaryField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    statement: {
      type: "text",
      nullable: true,
    },
    successCriterion: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    result: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    endpoints: {
      verifies: [["requirement", "test-case"], ["hypothesis"]],
    },
    out: ["refines", "appliesTo", "dependsOn"],
    in: ["verifies", "documents", "refines"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "statement", format: "markdown" },
      { field: "successCriterion", format: "markdown" },
      { field: "result", format: "markdown" },
    ],
  },
} as const;
