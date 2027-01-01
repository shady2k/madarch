import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  sources: ["agents.md"],
  prefix: "skill",
  catalogId: "local.skill",
  kind: "doc.skill",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "summary",
  fields: {
    name: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    source: {
      type: "text",
      nullable: true,
    },
    skillVersion: {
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
    out: ["has-statement", "uses", "refines", "dependsOn"],
    in: ["uses", "documents", "refines"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "summary", kind: "field" }],
  },
} as const;
