import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "risk",
  sources: ["arc42.risks-and-debt"],
  catalogId: "local.risk",
  kind: "doc.risk",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "RISK",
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
    likelihood: {
      type: "value-set-value",
      nullable: true,
    },
    impact: {
      type: "value-set-value",
      nullable: true,
    },
    mitigation: {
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
    out: ["affects", "mitigatedBy", "refines"],
    in: ["mitigates", "documents", "refines"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "mitigation", format: "markdown" },
    ],
  },
} as const;
