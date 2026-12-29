import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "scenario-step",
  sources: ["arc42.runtime-view"],
  catalogId: "arc42.scenario-step",
  kind: "arc42.scenario-step",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "stepMessage",
  fields: {
    name: {
      type: "text",
    },
    order: {
      type: "integer",
    },
    stepMessage: {
      type: "text",
      nullable: true,
    },
    asynchronous: {
      type: "boolean",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "scenario-step-scenario",
    relationType: "scenario-step-scenario",
    side: "from",
    target: "runtime-scenario",
  },
  relations: {
    out: ["partOf", "triggers", "scenario-step-scenario"],
    in: ["hasPart"],
    endpoints: {
      "scenario-step-scenario": [["scenario-step"], ["runtime-scenario"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "stepMessage", format: "plain" }],
  },
  grounding: {
    blocks: [
      { field: "stepMessage", kind: "field" },
    ],
  },
} as const;
