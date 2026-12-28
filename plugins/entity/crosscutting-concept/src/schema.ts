import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "crosscutting-concept",
  sources: ["arc42.crosscutting-concepts"],
  catalogId: "arc42.crosscutting-concept",
  kind: "arc42.crosscutting-concept",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: { type: "text" },
    description: { type: "text", nullable: true },
    category: { type: "text", nullable: true },
  },
  key: ["name"],
  relations: {
    out: ["appliesTo", "partOf"],
    in: ["appliesTo", "hasPart", "documents"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
