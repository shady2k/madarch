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
  structuralGrounding: true,
  keyEdge: {
    role: "state-belongs-to-machine",
    relationType: "state-belongs-to-machine",
    side: "from",
    target: "state-machine",
  },
  relations: {
    exact: [
      {
        relation: "state-belongs-to-machine",
        to: "state-machine",
        labels: {
          en: ["State machine", "Has state"],
          ru: ["Конечный автомат", "Содержит состояние"],
        },
      },
    ],
    out: ["constrains", "state-belongs-to-machine"],
    in: ["transition-from", "transition-to"],
    managed: ["transition-from", "transition-to"],
  },
} as const;
