import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "software-system",
  catalogId: "c4.software-system",
  kind: "c4.software-system",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: { type: "text" },
    description: { type: "text", nullable: true },
  },
  key: ["name"],
  keyEdge: {
    role: "product",
    relationType: "hasSystem",
    side: "to",
    target: "product",
    optional: true,
    requiredForFill: true,
  },
  relations: {
    out: ["hasPart", "partOf", "software-system.contains", "architecture.serves-domain"],
    in: [
      "hasPart",
      "software-system.contains",
      "describes",
      "documents",
      "doc.use-case-system",
      "arc42.runtime-scenario-system",
      "doc.adr-system",
      "hasSystem",
    ],
    keyOnly: ["doc.use-case-system", "arc42.runtime-scenario-system"],
    endpoints: {
      "software-system.contains": [["software-system"], ["software-system"]],
      "architecture.serves-domain": [["software-system", "component"], ["domain"]],
      "doc.use-case-system": [["use-case"], ["software-system"]],
      "arc42.runtime-scenario-system": [["runtime-scenario"], ["software-system"]],
      "doc.adr-system": [["adr"], ["software-system"]],
      hasSystem: [["product"], ["software-system"]],
    },
  },
} as const;
