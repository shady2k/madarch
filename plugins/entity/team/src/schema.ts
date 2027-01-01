import { locales, t } from "./messages.ts";

const OWNS_TARGETS = [
  "product",
  "goal",
  "feature",
  "host",
  "environment",
  "deployment",
  "document",
  "component",
  "service",
  "software-system",
] as const;

export const schema = {
  dag: "dependencies",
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
    acyclic: ["partOf", "hasPart"],
    exact: [
      {
        relation: "memberOf",
        to: "organization",
        labels: { en: ["Member of", "Has member"], ru: ["Состоит в", "Включает участника"] },
      },
      ...OWNS_TARGETS.map(
        (to) =>
          ({
            relation: "owns",
            to,
            labels: { en: ["Owns", "Owned by"], ru: ["Владеет", "В собственности"] },
          }) as const,
      ),
    ],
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
      { relation: "memberOf", targets: ["organization"], count: 1, minCount: true, requiredFor: ["fill"] },
    ],
  },
} as const;
