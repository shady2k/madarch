import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "feature",
  sources: ["cucumber.gherkin", "atlassian.jira-epic"],
  catalogId: "local.feature",
  kind: "feature",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "FEAT",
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
    status: {
      type: "value-set-value",
      values: ["planned", "in_progress", "done", "cancelled"],
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      values: ["low", "medium", "high", "urgent"],
      nullable: true,
    },
  },
  key: ["identifier"],
  unscopedKey: true,
  keyEdge: {
    role: "goal",
    relationType: "delivers",
    side: "from",
    target: "goal",
    optional: true,
    requiredForFill: true,
    linkable: true,
  },
  relations: {
    out: ["delivers", "inMilestone", "partOf", "hasPart", "forPersona", "ownedBy", "blocks", "implements", "relatesTo"],
    in: ["partOf", "hasPart", "blocks", "implements", "owns", "documents", "relatesTo"],
    legacyIds: ["implements"],
    endpoints: {
      delivers: [["feature"], ["goal"]],
      inMilestone: [["feature"], ["milestone"]],
      forPersona: [["use-case", "feature"], ["persona"]],
      implements: [
        ["task", "feature"],
        ["feature", "requirement", "use-case"],
      ],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
} as const;
