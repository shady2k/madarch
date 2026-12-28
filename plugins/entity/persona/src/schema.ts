import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "persona",
  sources: ["nngroup.persona"],
  catalogId: "local.persona",
  kind: "persona",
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
    goals: {
      type: "text-list",
      nullable: true,
    },
    pains: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["partOf", "relatesTo"],
    in: ["primaryActor", "forPersona", "documents", "relatesTo"],
    endpoints: {
      primaryActor: [["use-case"], ["role", "persona"]],
      forPersona: [["use-case", "feature", "user-story"], ["persona"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "goals", format: "plain" },
      { field: "pains", format: "plain" },
    ],
  },
} as const;
