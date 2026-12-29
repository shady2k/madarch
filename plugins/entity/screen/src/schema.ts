import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "screen",
  sources: ["nngroup.usability-testing"],
  catalogId: "local.screen",
  kind: "design.screen",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "SCR",
  titleField: "name",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    route: {
      type: "text",
      nullable: true,
    },
    summary: {
      type: "text",
      nullable: true,
    },
    doopUrl: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["identifier"],
  idempotentCreate: true,
  relations: {
    out: ["supports", "usesComponent", "partOf", "documents"],
    in: ["hasPart", "documents", "refines", "targets", "design.frame-screen"],
    endpoints: {
      targets: [["review-finding"], ["pull-request", "design-frame", "screen", "file"]],
      "design.frame-screen": [["design-frame"], ["screen"]],
      supports: [["screen"], ["use-case"]],
      usesComponent: [["screen"], ["ui-component"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
} as const;
