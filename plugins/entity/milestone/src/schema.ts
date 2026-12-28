import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "milestone",
  sources: ["github.milestones"],
  catalogId: "local.milestone",
  kind: "milestone",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "MS",
  summaryField: "criterion",
  titleField: "name",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    target_date: {
      type: "timestamp",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    criterion: {
      type: "text",
      nullable: true,
    },
    criteria: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["identifier"],
  legacyKey: ["name"],
  relations: {
    out: ["work-executor", "parent", "blocks", "hasPart", "work.depends-on"],
    in: [
      "verifies",
      "affects",
      "inMilestone",
      "appliesTo",
      "work-reservation-root",
      "work-reservation-member",
      "work-order-exception-task",
      "parent",
      "blocks",
      "partOf",
      "work.depends-on",
    ],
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
      inMilestone: [["feature"], ["milestone"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "criterion", format: "markdown" },
      { field: "criteria", format: "plain" },
    ],
  },
} as const;
