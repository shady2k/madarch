import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "state",
  sources: ["omg.uml.2.5.1.state-machines"],
  catalogId: "uml.state",
  kind: "uml.state",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "stateLabel",
  fields: {
    name: {
      type: "text",
    },
    stateLabel: {
      type: "text",
      nullable: true,
    },
    initial: {
      type: "boolean",
      nullable: true,
    },
    final: {
      type: "boolean",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "state-belongs-to-machine",
    relationType: "state-belongs-to-machine",
    side: "from",
    target: "state-machine",
  },
  relations: {
    out: ["partOf", "constrains", "state-belongs-to-machine"],
    in: ["hasPart", "transition-from", "transition-to"],
    managed: ["transition-from", "transition-to"],
    endpoints: {
      "state-belongs-to-machine": [["state"], ["state-machine"]],
      "transition-from": [["transition"], ["state"]],
      "transition-to": [["transition"], ["state"]],
    },
  },
} as const;
