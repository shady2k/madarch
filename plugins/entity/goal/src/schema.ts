import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "goal",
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
  relations: {
    out: ["partOf", "hasPart", "parent", "ownedBy", "relatesTo"],
    in: ["hasGoal", "delivers", "parent", "owns", "documents", "relatesTo"],
    endpoints: {
      hasGoal: [["product"], ["goal"]],
      delivers: [["feature"], ["goal"]],
      parent: [["goal"], ["goal"]],
    },
    acyclic: ["parent"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
