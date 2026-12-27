import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "runtime-scenario",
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
  relations: {
    out: ["hasPart", "realises", "implements"],
    in: ["documents", "defines", "scenario-step-scenario"],
    keyOnly: ["scenario-step-scenario"],
    endpoints: {
      "scenario-step-scenario": [["scenario-step"], ["runtime-scenario"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
