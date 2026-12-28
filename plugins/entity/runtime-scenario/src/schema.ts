import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "runtime-scenario",
  sources: ["arc42.runtime-view"],
  catalogId: "arc42.runtime-scenario",
  kind: "arc42.runtime-scenario",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: {
      type: "text",
    },
    trigger: {
      type: "text",
      nullable: true,
    },
    description: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "software-system",
    relationType: "arc42.runtime-scenario-system",
    side: "from",
    target: "software-system",
    optional: true,
    requiredForFill: true,
  },
  relations: {
    out: ["hasPart", "realises", "implements", "arc42.runtime-scenario-system"],
    in: ["documents", "defines", "scenario-step-scenario"],
    keyOnly: ["scenario-step-scenario"],
    endpoints: {
      "scenario-step-scenario": [["scenario-step"], ["runtime-scenario"]],
      "arc42.runtime-scenario-system": [["runtime-scenario"], ["software-system"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
