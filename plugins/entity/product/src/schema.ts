import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "product",
  sources: ["backstage.catalog.system-model"],
  catalogId: "local.product",
  kind: "product",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "PROD",
  titleField: "name",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    vision: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["draft", "active", "paused", "archived"],
      nullable: true,
    },
    audience: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["hasGoal", "hasSystem", "ownedBy", "hasPart", "relatesTo"],
    in: ["partOf", "owns", "documents", "relatesTo", "milestone-product", "appliesTo", "affects", "known-issue-scope"],
    endpoints: {
      hasGoal: [["product"], ["goal"]],
      hasSystem: [["product"], ["software-system"]],
      "milestone-product": [["milestone"], ["product"]],
      "known-issue-scope": [["known-issue"], ["product", "software-system"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "vision", format: "markdown" },
      { field: "audience", format: "markdown" },
    ],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
      { field: "vision", kind: "field" },
      { field: "audience", kind: "field" },
    ],
  },
} as const;
