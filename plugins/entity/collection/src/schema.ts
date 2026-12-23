import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "collection",
  catalogId: "local.collection",
  kind: "collection",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "col-",
  titleField: "name",
  fields: {
    key: { type: "text" },
    name: { type: "text" },
    description: { type: "text", nullable: true },
    sourceOperation: { type: "text" },
    sourceKind: { type: "text" },
    defaultColumns: { type: "text-list", nullable: true },
    defaultSortJson: { type: "text", nullable: true },
    defaultFilterJson: { type: "text", nullable: true },
  },
  key: ["key"],
  relations: { out: [], in: [] },
  presentation: { version: "1.0.0", bodyFields: [], acceptsBlocks: false, selfEmbed: true },
} as const;
