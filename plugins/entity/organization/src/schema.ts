import { locales, t } from "./messages.ts";

const OWNS_TARGETS = [
  "product",
  "goal",
  "feature",
  "host",
  "environment",
  "deployment",
  "document",
  "team",
  "component",
  "service",
  "software-system",
] as const;

export const schema = {
  dag: "dependencies",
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
    acyclic: ["partOf", "hasPart"],
    exact: OWNS_TARGETS.map(
      (to) =>
        ({
          relation: "owns",
          to,
          labels: { en: ["Owns", "Owned by"], ru: ["Владеет", "В собственности"] },
        }) as const,
    ),
    out: ["has-statement", "hasPart", "partOf", "owns", "relatesTo"],
    in: ["memberOf", "partOf", "ownedBy", "documents", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "summary", kind: "field" }],
  },
} as const;
