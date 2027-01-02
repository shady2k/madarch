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
  structuralGrounding: true,
  keyEdge: {
    role: "transition-machine",
    relationType: "transition-machine",
    side: "from",
    target: "state-machine",
  },
  relations: {
    exact: [
      {
        relation: "transition-machine",
        to: "state-machine",
        labels: {
          en: ["State machine", "Has transition"],
          ru: ["Конечный автомат", "Содержит переход"],
        },
      },
      {
        relation: "transition-from",
        to: "state",
        labels: {
          en: ["From state", "Outgoing transition"],
          ru: ["Исходное состояние", "Исходящий переход"],
        },
      },
      {
        relation: "transition-to",
        to: "state",
        labels: {
          en: ["To state", "Incoming transition"],
          ru: ["Целевое состояние", "Входящий переход"],
        },
      },
      {
        relation: "transition-event",
        to: "state-event",
        labels: {
          en: ["State event", "Triggers transition"],
          ru: ["Событие перехода", "Вызывает переход"],
        },
      },
    ],
    out: ["transition-machine", "transition-from", "transition-to", "transition-event"],
    in: [],
    required: {
      "transition-from": { target: "state", count: 1, targetOwnerRelation: "state-belongs-to-machine" },
      "transition-to": { target: "state", count: 1, targetOwnerRelation: "state-belongs-to-machine" },
    },
  },
} as const;
