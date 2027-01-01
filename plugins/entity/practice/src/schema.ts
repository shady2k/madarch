import { locales, t } from "./messages.ts";

const ENFORCED_BY_TARGETS = ["rule", "ci-job", "ci-workflow", "test-case"] as const;

export const schema = {
  dag: "dependencies",
  prefix: "practice",
  sources: ["agilealliance.retrospective"],
  catalogId: "local.practice",
  kind: "doc.practice",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "PRAC",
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
    scope: {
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
    exact: ENFORCED_BY_TARGETS.map(
      (to) =>
        ({
          relation: "enforcedBy",
          to,
          labels: { en: ["Enforced by", "Enforces"], ru: ["Обеспечивается", "Обеспечивает"] },
        }) as const,
    ),
    out: ["has-statement", "enforcedBy", "refines", "dependsOn"],
    in: ["documents", "refines", "uses"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "scope", format: "markdown" },
    ],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
      { field: "scope", kind: "field" },
    ],
  },
} as const;
