import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "review-finding",
  sources: ["github.pull-request-reviews"],
  catalogId: "local.review-finding",
  kind: "code.review-finding",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "title",
  summaryField: "description",
  fields: {
    title: {
      type: "text",
    },
    description: {
      type: "text",
      nullable: true,
    },
    kind: {
      type: "text",
      nullable: true,
    },
    severity: {
      type: "value-set-value",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["open", "active", "resolved", "dismissed"],
      nullable: true,
    },
    location: {
      type: "text",
      nullable: true,
    },
    recommendation: {
      type: "text",
      nullable: true,
    },
  },
  key: ["title"],
  relations: {
    exact: [
      {
        relation: "targets",
        to: "pull-request",
        labels: { en: ["Targets", "Has review finding"], ru: ["Относится к", "Имеет замечание"] },
      },
      {
        relation: "targets",
        to: "design-frame",
        labels: { en: ["Targets", "Has review finding"], ru: ["Относится к", "Имеет замечание"] },
      },
      {
        relation: "targets",
        to: "screen",
        labels: { en: ["Targets", "Has review finding"], ru: ["Относится к", "Имеет замечание"] },
      },
      {
        relation: "targets",
        to: "file",
        labels: { en: ["Targets", "Has review finding"], ru: ["Относится к", "Имеет замечание"] },
      },
    ],
    out: ["targets", "documents", "refines", "has-statement"],
    in: ["documents", "refines"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [
      { field: "description", format: "markdown" },
      { field: "recommendation", format: "markdown" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [
      { field: "description", kind: "field" },
      { field: "recommendation", kind: "field" },
    ],
    requiredRelations: [
      {
        relation: "targets",
        targets: ["pull-request", "design-frame", "screen", "file"],
        count: 1,
        minCount: true,
        requiredFor: ["active"],
      },
    ],
  },
} as const;
