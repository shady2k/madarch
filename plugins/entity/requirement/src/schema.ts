import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "requirement",
  catalogId: "iso29148.requirement",
  kind: "doc.requirement",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "req-",
  titleField: "title",
  authoringGuide: "Provide a short title separately from the full requirement statement.",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
      nullable: true,
    },
    statement: {
      type: "text",
    },
    type: {
      type: "text",
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["refines", "verifies", "satisfies"],
    in: ["satisfies", "refines", "documents", "implements"],
    endpoints: { implements: [["task"], ["requirement"]] },
    legacyIds: ["implements"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "statement", format: "text" }],
  },
} as const;
