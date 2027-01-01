import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "state-event",
  sources: ["omg.uml.2.5.1.events"],
  catalogId: "uml.event",
  kind: "uml.event",
  title: t("title"),
  locales,
  menu: t("menu"),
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
    status: { type: "value-set-value", nullable: true, values: ["active", "draft"] },
  },
  key: ["name"],
  relations: {
    out: ["has-statement"],
    in: ["transition-event"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
  grounding: {
    publication: { values: ["active"] },
    strictAutomationDraft: true,
    blocks: [{ field: "description", kind: "field" }],
    requiredRelations: [
      {
        relation: "transition-event",
        targets: ["transition"],
        count: 1,
        minCount: true,
        incoming: true,
        parent: true,
        requiredFor: ["active"],
      },
    ],
  },
} as const;
