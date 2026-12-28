import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "goal",
  sources: ["omg.bmm"],
  catalogId: "local.goal",
  kind: "goal",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "GOAL",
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
    metric: {
      type: "text",
      nullable: true,
    },
    target: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["planned", "active", "achieved", "missed", "cancelled"],
      nullable: true,
    },
  },
  key: ["identifier"],
  unscopedKey: true,
  keyEdge: {
    role: "product",
    relationType: "hasGoal",
    side: "to",
    target: "product",
    optional: true,
    requiredForFill: true,
    linkable: true,
  },
  relations: {
    out: ["partOf", "hasPart", "ownedBy", "relatesTo"],
    in: ["hasGoal", "delivers", "owns", "documents", "relatesTo"],
    endpoints: {
      hasGoal: [["product"], ["goal"]],
      delivers: [["feature"], ["goal"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
} as const;
