import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "note",
  sources: [internalEntityCatalogSource],
  catalogId: "local.note",
  kind: "doc.note",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "title",
  summaryField: "body",
  fields: {
    title: {
      type: "text",
    },
    body: {
      type: "text",
      nullable: true,
    },
    tags: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["title"],
  relations: {
    out: ["has-statement", "partOf", "documents", "relatesTo"],
    in: ["hasPart", "authoredBy", "documents", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "body", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "body", kind: "field" }],
  },
} as const;
