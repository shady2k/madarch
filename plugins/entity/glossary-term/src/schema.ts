import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "glossary-term",
  catalogId: "local.glossary-term",
  kind: "doc.term",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "GT",
  titleField: "name",
  summaryField: "definition",
  fields: {
    name: {
      type: "text",
    },
    definition: {
      type: "text",
    },
    synonyms: {
      type: "text-list",
      nullable: true,
    },
    context: {
      type: "text",
      nullable: true,
    },
    ambiguous: {
      type: "text",
      nullable: true,
    },
    identifier: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      values: ["active", "deprecated"],
    },
  },
  key: ["identifier"],
  relations: {
    out: ["defines", "partOf", "implements", "describes", "documents", "relatesTo"],
    in: ["uses", "defines", "documents", "describes", "refines", "partOf", "relatesTo"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
