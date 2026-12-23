import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "query",
  catalogId: "local.query",
  kind: "query",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "qry-",
  titleField: "title",
  fields: {
    key: { type: "text" },
    title: { type: "text" },
    description: { type: "text", nullable: true },
    sourceOperation: { type: "text" },
    sourceKind: { type: "text" },
    requiredParentRelation: { type: "text", nullable: true },
    requiredParentKind: { type: "text", nullable: true },
    filterJson: { type: "text", nullable: true },
    sortJson: { type: "text", nullable: true },
    columns: { type: "text-list", nullable: true },
  },
  key: ["key"],
  relations: { out: [], in: [] },
  presentation: { version: "1.0.0", bodyFields: [], acceptsBlocks: false, selfEmbed: true },
} as const;
