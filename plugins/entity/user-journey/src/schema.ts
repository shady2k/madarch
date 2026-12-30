import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "user-journey",
  sources: [internalEntityCatalogSource],
  catalogId: "local.user-journey",
  kind: "doc.user-journey",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "UJ",
  titleField: "name",
  summaryField: "outcome",
  fields: {
    identifier: { type: "text" },
    name: { type: "text" },
    outcome: { type: "text" },
  },
  key: ["identifier"],
  relations: {
    out: ["primaryActor", "journey-use-case", "partOf", "has-statement"],
    in: [],
    required: { primaryActor: { target: ["role", "persona"], count: 1 } },
    ordered: ["journey-use-case"],
    endpoints: {
      primaryActor: [["user-journey"], ["role", "persona"]],
      "journey-use-case": [["user-journey"], ["use-case"]],
      partOf: [["user-journey"], ["product"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "outcome", format: "plain" }],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [{ field: "outcome", kind: "field", required: true }],
    requiredRelations: [
      { relation: "partOf", targets: ["product"], count: 1, minCount: true, requiredFor: ["active"] },
      { relation: "primaryActor", targets: ["role", "persona"], count: 1, requiredFor: ["active", "fill"] },
      {
        relation: "journey-use-case",
        targets: ["use-case"],
        count: 1,
        minCount: true,
        requirePublished: true,
        requiredFor: ["active"],
      },
    ],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable route code such as UJ-001.",
          name: "Name the route from the primary actor’s perspective.",
          outcome: "State the observable result that the use cases deliver together.",
        },
        avoid: [
          "Link existing use cases in execution order. Record branch conditions in the relation notes.",
          "Keep individual steps and screens in their use cases.",
        ],
        example: "Source onboarding — an analyst connects a source, then populates the graph for the first time.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код маршрута, например UJ-001.",
          name: "Назовите маршрут с точки зрения основного участника.",
          outcome: "Укажите наблюдаемый результат, который сценарии дают вместе.",
        },
        avoid: [
          "Свяжите существующие сценарии в порядке выполнения. Условия ветвления укажите в примечаниях к связям.",
          "Шаги и экраны остаются в сценариях.",
        ],
        example: "Подключение источника — аналитик подключает источник, затем впервые заполняет граф.",
      },
    },
  },
} as const;
