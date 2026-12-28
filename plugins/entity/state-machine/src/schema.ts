import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "state-machine",
  sources: ["omg.uml.2.5.1.state-machines"],
  catalogId: "uml.state-machine",
  kind: "uml.state-machine",
  title: t("title"),
  locales,
  menu: t("menu"),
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
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
} as const;
