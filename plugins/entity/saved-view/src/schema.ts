import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "saved-view",
  catalogId: "local.saved-view",
  kind: "view.saved-view",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "view-",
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
