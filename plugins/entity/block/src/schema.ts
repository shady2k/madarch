import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "block",
  catalogId: "local.block",
  kind: "doc.block",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "block-",
  titleField: "title",
  fields: {
    name: {
      type: "text",
    },
    title: {
      type: "text",
    },
    embedSourceKind: {
      type: "text",
      nullable: true,
    },
    embedSourceId: {
      type: "text",
      nullable: true,
    },
    embedViewKind: {
      type: "text",
      nullable: true,
    },
    embedViewId: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["has-statement"],
    in: ["has-block"],
    endpoints: {
      "has-statement": [["block"], ["statement"]],
    },
  },
} as const;
