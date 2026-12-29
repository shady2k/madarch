import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "idea",
  sources: [internalEntityCatalogSource],
  catalogId: "local.idea",
  kind: "doc.idea",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "IDEA",
  summaryField: "description",
  titleField: "title",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    description: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["new", "exploring", "promoted", "parked", "rejected"],
    },
    sources: {
      type: "text-list",
      nullable: true,
    },
    owner: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["partOf", "leads-to"],
    in: ["investigates", "describes", "documents"],
    endpoints: {
      partOf: [["idea"], ["product", "software-system"]],
      "leads-to": [["idea"], ["hypothesis", "open-question", "feature"]],
      investigates: [["research"], ["idea", "hypothesis", "open-question"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
