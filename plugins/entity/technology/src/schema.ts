import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "technology",
  catalogId: "local.technology",
  kind: "local.technology",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "tech-",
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
    out: ["dependsOn", "partOf"],
    in: ["dependsOn"],
  },
} as const;
