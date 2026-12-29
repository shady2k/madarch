import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "technical-debt",
  sources: ["arc42.risks-and-debt"],
  catalogId: "local.technical-debt",
  kind: "doc.technical-debt",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "DEBT",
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
    severity: {
      type: "value-set-value",
      nullable: true,
    },
    remediation: {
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
    out: ["affects", "partOf", "dependsOn", "refines"],
    in: ["implements", "documents", "refines"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "remediation", format: "markdown" },
    ],
  },
} as const;
