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
      "code.module-folder": [["module"], ["directory"]],
      "code.module-repository": [["module"], ["repository"]],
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
