import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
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
  relations: {
    out: ["hasPart", "partOf", "software-system.contains", "architecture.serves-domain"],
    in: ["hasPart", "software-system.contains", "describes", "documents", "doc.use-case-system"],
    keyOnly: ["doc.use-case-system"],
    endpoints: {
      "software-system.contains": [["software-system"], ["software-system"]],
      "architecture.serves-domain": [["software-system", "component"], ["domain"]],
      "doc.use-case-system": [["use-case"], ["software-system"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
