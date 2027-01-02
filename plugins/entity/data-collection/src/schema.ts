import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { OBJECT_LIST_LAYOUT } from "@madarch/contract-object";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "data-collection",
  sources: [internalEntityCatalogSource],
  catalogId: "local.collection",
  kind: "view.collection",
  title: t("title"),
  menu: t("menu"),
  locales,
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
  relations: { out: ["has-statement"], in: [] },
  presentation: {
    version: "1.0.0",
    bodyFields: [{ field: "description", format: "markdown" }],
    acceptsBlocks: false,
    selfEmbed: true,
    layout: OBJECT_LIST_LAYOUT,
    navigationSourceField: "sourceOperation",
  },
  grounding: {
    blocks: [{ field: "description", kind: "field" }],
  },
} as const;
