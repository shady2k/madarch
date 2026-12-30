import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "team",
  sources: ["w3c.org.units"],
  catalogId: "local.team",
  kind: "org.team",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "summary",
  fields: {
    name: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    purpose: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["partOf", "hasPart", "owns", "memberOf", "relatesTo", "has-statement"],
    in: ["memberOf", "ownedBy", "hasPart", "documents", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "purpose", format: "markdown" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [
      { field: "summary", kind: "field" },
      { field: "purpose", kind: "field" },
    ],
    requiredRelations: [
      { relation: "memberOf", targets: ["organization"], count: 1, minCount: true, requiredFor: ["active"] },
    ],
  },
} as const;
