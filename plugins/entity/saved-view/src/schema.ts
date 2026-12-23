import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "saved-view",
  catalogId: "local.saved-view",
  kind: "saved-view",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "view-",
  titleField: "title",
  fields: {
    key: { type: "text" },
    title: { type: "text" },
    sourceKind: { type: "text" },
    sourceId: { type: "text" },
    settingsJson: { type: "text" },
    isDefault: { type: "boolean", nullable: true },
  },
  key: ["key"],
  relations: { out: [], in: [] },
} as const;
