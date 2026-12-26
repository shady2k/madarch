import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "design-frame",
  catalogId: "local.design-frame",
  kind: "design.frame",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "viewport",
  fields: {
    name: {
      type: "text",
    },
    canvasId: {
      type: "text",
      nullable: true,
    },
    frameId: {
      type: "text",
      nullable: true,
    },
    viewport: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    doopUrl: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "design.frame-screen",
    relationType: "design.frame-screen",
    side: "from",
    target: "screen",
  },
  relations: {
    out: ["design.frame-screen", "usesComponent", "documents"],
    in: ["targets", "documents", "refines"],
    endpoints: {
      "design.frame-screen": [["design-frame"], ["screen"]],
      usesComponent: [["design-frame"], ["ui-component"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
