import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "requirement",
  sources: ["iso.29148.2018"],
  catalogId: "iso29148.requirement",
  kind: "doc.requirement",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "FR",
  titleField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    statement: {
      type: "text",
    },
    type: {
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
    out: ["refines", "verifies", "satisfies", "partOf"],
    in: ["verifies", "affects", "satisfies", "refines", "documents", "implements"],
    endpoints: {
      verifies: [
        ["acceptance-criterion", "requirement", "test-case"],
        [
          "requirement",
          "use-case",
          "rule",
          "statement",
          "adr",
          "task",
          "milestone",
          "component",
          "contract",
          "api-operation",
          "service",
          "module",
          "user-story",
          "hypothesis",
        ],
      ],
      affects: [["open-question"], ["milestone", "requirement", "adr", "component", "task"]],
      implements: [["task", "feature"], ["requirement"]],
      partOf: [["requirement"], ["feature"]],
    },
    legacyIds: ["implements"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
