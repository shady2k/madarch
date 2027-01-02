import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  sources: ["storybook.csf"],
  prefix: "ui-component",
  catalogId: "local.ui-component",
  kind: "design.ui-component",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: {
      type: "text",
    },
    description: {
      type: "text",
      nullable: true,
    },
    category: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    exact: [
      {
        relation: "realises",
        to: "file",
        labels: { en: ["Realises", "Realised by"], ru: ["Реализует", "Реализуется"] },
      },
      {
        relation: "realises",
        to: "module",
        labels: { en: ["Realises", "Realised by"], ru: ["Реализует", "Реализуется"] },
      },
    ] as const,
    out: ["has-statement", "realises", "documents", "dependsOn"],
    in: ["usesComponent", "documents", "refines", "dependsOn"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "description", kind: "field" }],
  },
} as const;
