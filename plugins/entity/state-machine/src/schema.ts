import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "state-machine",
  catalogId: "uml.state-machine",
  kind: "uml.state-machine",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "sm-",
  titleField: "name",
  summaryField: "description",
  fields: {
    name: {
      type: "text",
    },
    lifecycle_of: {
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
    out: ["hasPart", "defines"],
    in: ["defines", "partOf", "constrains", "state-belongs-to-machine", "transition-machine"],
    keyOnly: ["state-belongs-to-machine", "transition-machine"],
    endpoints: {
      "state-belongs-to-machine": [["state"], ["state-machine"]],
      "transition-machine": [["transition"], ["state-machine"]],
    },
  },
} as const;
