import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "glossary-term",
  catalogId: "local.glossary-term",
  kind: "doc.term",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "gt-",
  titleField: "name",
  summaryField: "definition",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    synonyms: {
      type: "text-list",
      nullable: true,
    },
    definition: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      values: ["active", "deprecated"],
    },
    context: {
      type: "text",
      nullable: true,
    },
    ambiguous: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["defines", "partOf", "implements", "describes", "documents", "relatesTo"],
    in: ["uses", "defines", "documents", "describes", "refines", "partOf", "relatesTo"],
  },
} as const;
