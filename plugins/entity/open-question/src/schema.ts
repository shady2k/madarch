import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "open-question",
  sources: [internalEntityCatalogSource],
  catalogId: "local.open-question",
  kind: "doc.open-question",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "OQ",
  summaryField: "context",
  titleField: "title",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    context: {
      type: "text",
    },
    options: {
      type: "text",
      nullable: true,
    },
    recommendation: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["open", "resolved", "deferred"],
    },
    owner: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["partOf", "resolved-by", "affects", "owned-by", "blocks"],
    in: ["blocks", "decides", "describes", "documents", "leads-to", "investigates"],
    endpoints: {
      "resolved-by": [["open-question"], ["adr"]],
      "owned-by": [["open-question"], ["person"]],
      affects: [["open-question"], ["milestone", "requirement", "adr", "component", "task"]],
      partOf: [["open-question"], ["milestone"]],
      "leads-to": [["idea"], ["hypothesis", "open-question", "feature"]],
      investigates: [["research"], ["idea", "hypothesis", "open-question"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "context", format: "markdown" },
      { field: "options", format: "markdown" },
      { field: "recommendation", format: "markdown" },
    ],
  },
} as const;
