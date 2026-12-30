import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "known-issue",
  sources: ["istqb.glossary.defect"],
  catalogId: "local.known-issue",
  kind: "doc.known-issue",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "symptom",
  fields: {
    name: {
      type: "text",
    },
    symptom: {
      type: "text",
      nullable: true,
    },
    fix: {
      type: "text",
      nullable: true,
    },
    issueCommand: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["draft", "active", "resolved", "retired"],
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    exact: [
      {
        relation: "known-issue-scope",
        to: "product",
        labels: { en: ["Applies to", "Known issues"], ru: ["Относится к", "Известные проблемы"] },
      },
      {
        relation: "known-issue-scope",
        to: "software-system",
        labels: { en: ["Applies to", "Known issues"], ru: ["Относится к", "Известные проблемы"] },
      },
    ],
    out: ["refines", "documents", "known-issue-scope", "has-statement"],
    in: ["refines", "documents"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [
      { field: "symptom", format: "markdown" },
      { field: "fix", format: "markdown" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [
      { field: "symptom", kind: "field" },
      { field: "fix", kind: "field" },
    ],
    requiredRelations: [
      {
        relation: "known-issue-scope",
        targets: ["product", "software-system"],
        count: 1,
        minCount: true,
        requiredFor: ["active"],
      },
    ],
  },
} as const;
