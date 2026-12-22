import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "domain",
  catalogId: "backstage.domain",
  kind: "backstage.domain",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "dom-",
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
} as const;
