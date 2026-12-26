import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "bounded-context",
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
} as const;
