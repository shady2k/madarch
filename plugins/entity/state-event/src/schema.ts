import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "state-event",
  catalogId: "uml.event",
  kind: "uml.event",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "sev-",
  titleField: "name",
  summaryField: "description",
  fields: {
    name: {
      type: "text",
    },
    description: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["triggers"],
    in: ["triggers", "transition-event"],
    endpoints: {
      "transition-event": [["transition"], ["state-event"]],
    },
  },
} as const;
