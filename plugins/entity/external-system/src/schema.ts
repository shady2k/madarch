import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "external-system",
  sources: ["c4.abstractions"],
  catalogId: "c4.external-system",
  kind: "c4.external-system",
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
  },
  key: ["name"],
  relations: {
    out: ["c4.uses"],
    in: ["c4.uses"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
