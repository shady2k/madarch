import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "defect",
  sources: ["istqb.glossary.defect"],
  catalogId: "istqb.defect",
  kind: "istqb.defect",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "DEF",
  titleField: "name",
  summaryField: "severity",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    severity: {
      type: "text",
      nullable: true,
    },
    steps: {
      type: "text",
      nullable: true,
    },
    expected: {
      type: "text",
      nullable: true,
    },
    actual: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      nullable: true,
    },
    queue_position: {
      type: "integer",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["affects", "fixedBy", "hasPart", "work.depends-on"],
    in: ["foundBy", "partOf", "work.depends-on"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [
      { field: "steps", format: "markdown" },
      { field: "expected", format: "markdown" },
      { field: "actual", format: "markdown" },
    ],
  },
} as const;
