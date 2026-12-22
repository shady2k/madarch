import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "crosscutting-concept",
  catalogId: "arc42.crosscutting-concept",
  kind: "arc42.crosscutting-concept",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "xcc-",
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
} as const;
