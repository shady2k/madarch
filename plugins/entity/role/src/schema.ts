import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "role",
  sources: ["w3c.org.2014"],
  catalogId: "local.role",
  kind: "org.role",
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
    scope: {
      type: "value-set-value",
      values: ["organization", "product", "system", "team"],
      nullable: true,
    },
    responsibilities: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    required: { partOf: { target: ["product", "software-system", "organization"], count: 1 } },
    endpoints: {
      partOf: [
        ["role", "persona"],
        ["product", "software-system", "organization"],
      ],
      primaryActor: [["use-case"], ["role", "persona"]],
    },
    out: ["partOf", "relatesTo"],
    in: ["primaryActor", "holds", "assignedTo", "documents", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "responsibilities", format: "plain" },
    ],
  },
} as const;
