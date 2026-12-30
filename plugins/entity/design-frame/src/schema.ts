import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  sources: ["nngroup.design-systems"],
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
      type: "value-set-value",
      values: ["1440×900", "390×844"],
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
    exact: [
      {
        relation: "design.frame-screen",
        to: "screen",
        labels: { en: ["Belongs to screen", "Has design frame"], ru: ["Относится к экрану", "Содержит макет"] },
      },
      {
        relation: "usesComponent",
        to: "ui-component",
        labels: { en: ["Uses component", "Used in"], ru: ["Использует компонент", "Используется в"] },
      },
    ],
    out: ["design.frame-screen", "usesComponent", "documents"],
    in: ["targets", "documents", "refines"],
    endpoints: {
      targets: [["review-finding"], ["pull-request", "design-frame", "screen", "file"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
