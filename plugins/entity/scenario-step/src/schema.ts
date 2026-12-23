import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "scenario-step",
  catalogId: "arc42.scenario-step",
  kind: "arc42.scenario-step",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "step-",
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
} as const;
