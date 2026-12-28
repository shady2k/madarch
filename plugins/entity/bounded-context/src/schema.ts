import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "bounded-context",
  sources: ["ddd.reference"],
  catalogId: "ddd.bounded-context",
  kind: "ddd.bounded-context",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: { type: "text" },
    description: { type: "text", nullable: true },
  },
  key: ["name"],
  relations: {
    out: ["hasPart", "partOf"],
    in: ["partOf", "hasPart", "contains"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
