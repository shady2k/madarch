import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "user-story",
  sources: ["istqb.glossary.user-story"],
  catalogId: "local.user-story",
  kind: "doc.user-story",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "US",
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
    asA: {
      type: "text",
      nullable: true,
    },
    iWant: {
      type: "text",
      nullable: true,
    },
    soThat: {
      type: "text",
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["partOf", "refines", "forPersona"],
    in: ["verifies", "documents", "implements", "refines"],
    endpoints: {
      verifies: [["requirement", "test-case"], ["user-story"]],
      forPersona: [["user-story"], ["persona"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "asA", format: "markdown" },
      { field: "iWant", format: "markdown" },
      { field: "soThat", format: "markdown" },
    ],
  },
} as const;
