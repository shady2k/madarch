import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  sources: ["endoflife.date"],
  prefix: "technology",
  catalogId: "local.technology",
  kind: "local.technology",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "purpose",
  fields: {
    name: {
      type: "text",
    },
    techVersion: {
      type: "text",
      nullable: true,
    },
    purpose: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["has-statement", "dependsOn", "partOf"],
    in: ["dependsOn"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "purpose", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "purpose", kind: "field" }],
  },
} as const;
