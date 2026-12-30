import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "transition",
  sources: ["omg.uml.2.5.1.state-machines"],
  catalogId: "uml.transition",
  kind: "uml.transition",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "guard",
  fields: {
    name: {
      type: "text",
    },
    guard: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "transition-machine",
    relationType: "transition-machine",
    side: "from",
    target: "state-machine",
  },
  relations: {
    out: ["partOf", "triggers", "transition-machine", "transition-from", "transition-to", "transition-event"],
    in: ["partOf"],
    required: {
      "transition-from": { target: "state", count: 1, targetOwnerRelation: "state-belongs-to-machine" },
      "transition-to": { target: "state", count: 1, targetOwnerRelation: "state-belongs-to-machine" },
    },
    endpoints: {
      "transition-machine": [["transition"], ["state-machine"]],
      "transition-from": [["transition"], ["state"]],
      "transition-to": [["transition"], ["state"]],
      "transition-event": [["transition"], ["state-event"]],
    },
  },
} as const;
