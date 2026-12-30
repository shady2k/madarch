import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: ["c4.abstractions"],
  prefix: "module",
  catalogId: "local.module",
  kind: "code.module",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "responsibility",
  titleField: "name",
  fields: {
    name: {
      type: "text",
    },
    responsibility: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  legacyUnscopedId: true,
  keyEdge: {
    role: "code.module-repository",
    relationType: "code.module-repository",
    side: "from",
    target: "repository",
  },
  relations: {
    exact: [
      {
        relation: "code.module.contains",
        to: "module",
        labels: {
          en: ["Module contains", "Contained in module"],
          ru: ["Модуль содержит", "Входит в модуль"],
        },
      },
      {
        relation: "code.module-folder",
        to: "directory",
        labels: {
          en: ["Module directory", "Directory of module"],
          ru: ["Каталог модуля", "Содержит модуль"],
        },
      },
      {
        relation: "code.module-repository",
        to: "repository",
        labels: {
          en: ["Module repository", "Contains module"],
          ru: ["Репозиторий модуля", "Содержит модуль"],
        },
      },
    ],
    out: [
      "contains",
      "dependsOn",
      "providesApi",
      "consumesApi",
      "code.module.contains",
      "code.module-folder",
      "code.module-repository",
      "has-statement",
    ],
    in: ["verifies", "realises", "partOf", "code.module.contains", "component.implemented-by"],
    endpoints: {
      realises: [["ui-component"], ["file", "module"]],
      "component.implemented-by": [["component"], ["module"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "responsibility", format: "markdown" }],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [{ field: "responsibility", kind: "field" }],
  },
} as const;
