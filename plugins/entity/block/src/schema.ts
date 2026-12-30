import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "block",
  sources: [internalEntityCatalogSource],
  catalogId: "local.block",
  kind: "doc.block",
  title: t("title"),
  menu: t("menu"),
  locales,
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
    exact: [
      {
        relation: "has-statement",
        to: "statement",
        labels: { en: ["Has statement", "In block"], ru: ["Имеет утверждение", "В блоке"] },
      },
    ] as const,
    out: ["has-statement"],
    in: ["has-block"],
  },
} as const;
