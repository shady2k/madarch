import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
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
  relations: {
    out: ["contains", "dependsOn", "providesApi", "consumesApi", "code.module.contains", "code.module-folder"],
    in: ["verifies", "realises", "partOf", "code.module.contains", "component.implemented-by"],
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
      realises: [["ui-component"], ["file", "module"]],
      "component.implemented-by": [["component"], ["module"]],
      "code.module-folder": [["module"], ["directory"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "responsibility", format: "markdown" }],
  },
} as const;
