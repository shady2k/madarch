import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "organization",
  sources: ["w3c.org.units"],
  catalogId: "local.organization",
  kind: "org.organization",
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
    kind: {
      type: "value-set-value",
      values: ["company", "department", "customer", "partner", "vendor"],
      nullable: true,
    },
    website: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["hasPart", "partOf", "owns", "relatesTo"],
    in: ["memberOf", "partOf", "ownedBy", "documents", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
    ],
  },
} as const;
