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
    slug: { type: "text" },
    title: { type: "text" },
    description: { type: "text", nullable: true },
    sourceOperation: { type: "text" },
    sourceKind: { type: "text" },
    requiredParentRelation: { type: "text", nullable: true },
    requiredParentKind: { type: "text", nullable: true },
    filterJson: { type: "text", nullable: true },
    sortJson: { type: "text", nullable: true },
    defaultColumns: { type: "text-list", nullable: true },
  },
  key: ["slug"],
  relations: { out: [], in: [] },
  presentation: {
    version: "1.0.0",
    bodyFields: [],
    acceptsBlocks: false,
    selfEmbed: true,
    navigationSourceField: "sourceOperation",
  },
} as const;
