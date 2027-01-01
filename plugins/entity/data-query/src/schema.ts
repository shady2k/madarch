import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { OBJECT_LIST_LAYOUT } from "@madarch/contract-object";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  systemConfig: true,
  prefix: "data-query",
  sources: [internalEntityCatalogSource],
  catalogId: "local.query",
  kind: "view.query",
  title: t("title"),
  menu: t("menu"),
  locales,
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
    isDefault: { type: "boolean", technical: true, nullable: true },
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
