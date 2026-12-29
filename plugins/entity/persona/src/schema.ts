import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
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
    required: { partOf: { target: ["product", "software-system", "organization"], count: 1 } },
    out: ["partOf", "relatesTo"],
    in: ["primaryActor", "forPersona", "documents", "relatesTo"],
    endpoints: {
      partOf: [
        ["role", "persona"],
        ["product", "software-system", "organization"],
      ],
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
