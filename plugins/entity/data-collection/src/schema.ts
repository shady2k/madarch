import { OBJECT_LIST_LAYOUT } from "@madarch/contract-object";
import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "data-collection",
  catalogId: "local.collection",
  kind: "view.collection",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "col-",
  titleField: "name",
  fields: {
    slug: { type: "text", technical: true },
    name: { type: "text" },
    description: { type: "text", nullable: true },
    sourceOperation: { type: "text", technical: true },
    sourceKind: { type: "text", technical: true },
    defaultColumns: { type: "text-list", technical: true, nullable: true },
    defaultSortJson: { type: "text", technical: true, nullable: true },
    defaultFilterJson: { type: "text", technical: true, nullable: true },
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
