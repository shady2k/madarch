import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

const text = { type: "text" } as const;
export const schema = {
  dag: "root",
  prefix: "quote",
  sources: [internalEntityCatalogSource],
  catalogId: "local.quote",
  kind: "doc.quote",
  title: t("title"),
  menu: t("menu"),
  locales,
  titleField: "author",
  summaryField: "text",
  fields: { text, author: text, context: text, captureVia: text, reportedBy: text },
  key: ["reportedBy", "captureVia", "author", "context", "text"],
  relations: {
    out: [],
    in: ["grounded-in"],
    endpoints: { "grounded-in": [["statement"], ["quote"]] },
  },
} as const;
