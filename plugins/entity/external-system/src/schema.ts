import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "external-system",
  catalogId: "c4.external-system",
  kind: "c4.external-system",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "ext-",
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
} as const;
