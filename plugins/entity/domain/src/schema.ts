import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "domain",
  sources: ["backstage.catalog.system-model"],
  catalogId: "backstage.domain",
  kind: "backstage.domain",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: { type: "text" },
    description: { type: "text", nullable: true },
    type: { type: "value-set-value", nullable: true, values: ["core", "supporting", "generic"] },
  },
  key: ["name"],
  relations: {
    out: ["contains", "uses", "domain.contains"],
    in: ["domain.contains", "architecture.serves-domain", "partOf"],
    endpoints: {
      "domain.contains": [["domain"], ["domain"]],
      "architecture.serves-domain": [["software-system", "component"], ["domain"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
