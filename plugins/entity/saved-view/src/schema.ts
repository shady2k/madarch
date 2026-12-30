import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  systemConfig: true,
  dag: "root",
  prefix: "saved-view",
  sources: [internalEntityCatalogSource],
  catalogId: "local.saved-view",
  kind: "view.saved-view",
  title: t("title"),
  menu: t("menu"),
  locales,
  titleField: "title",
  fields: {
    slug: { type: "text" },
    title: { type: "text" },
    sourceKind: { type: "text" },
    ownerRefId: { type: "text" },
    settingsJson: { type: "text" },
    isDefault: { type: "boolean", nullable: true },
  },
  key: ["slug"],
  relations: { out: [], in: [] },
} as const;
