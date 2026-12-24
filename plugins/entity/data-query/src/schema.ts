import { OBJECT_LIST_LAYOUT } from "@madarch/contract-object";
import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "data-query",
  catalogId: "local.query",
  kind: "view.query",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "qry-",
  titleField: "title",
  fields: {
    slug: { type: "text", technical: true },
    title: { type: "text" },
    description: { type: "text", nullable: true },
    sourceOperation: { type: "text", technical: true },
    sourceKind: { type: "text", technical: true },
    requiredParentRelation: { type: "text", technical: true, nullable: true },
    requiredParentKind: { type: "text", technical: true, nullable: true },
    filterJson: { type: "text", technical: true, nullable: true },
    sortJson: { type: "text", technical: true, nullable: true },
    defaultColumns: { type: "text-list", technical: true, nullable: true },
  },
  key: ["slug"],
  relations: { out: [], in: [] },
  presentation: {
    version: "1.0.0",
    bodyFields: [],
    acceptsBlocks: false,
    selfEmbed: true,
    layout: OBJECT_LIST_LAYOUT,
    navigationSourceField: "sourceOperation",
  },
} as const;
