import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "acceptance-criterion",
  catalogId: "istqb.acceptance-criterion",
  kind: "istqb.acceptance-criterion",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "ac-",
  titleField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    statement: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["verifies"],
    in: ["verifies"],
  },
} as const;
