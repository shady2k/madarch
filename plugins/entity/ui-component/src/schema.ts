import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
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
    out: ["realises", "documents", "dependsOn"],
    in: ["usesComponent", "documents", "refines", "dependsOn"],
    endpoints: {
      realises: [["ui-component"], ["file", "module"]],
      usesComponent: [["screen", "design-frame"], ["ui-component"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
  grounding: {
    blocks: [
      { field: "description", kind: "field" },
    ],
  },
} as const;
