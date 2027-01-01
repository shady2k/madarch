import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  sources: ["scrum.guide.2020"],
  prefix: "hypothesis",
  catalogId: "local.hypothesis",
  kind: "doc.hypothesis",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "HYP",
  titleField: "title",
  summaryField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    statement: {
      type: "text",
      nullable: true,
    },
    successCriterion: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["draft", "active", "testing", "validated", "invalidated", "archived"],
      nullable: true,
    },
    result: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    exact: [
      {
        relation: "appliesTo",
        to: "product",
        labels: { en: ["Applies to", "Has hypothesis"], ru: ["Применяется к", "Имеет гипотезу"] },
      },
      {
        relation: "appliesTo",
        to: "goal",
        labels: { en: ["Applies to", "Has hypothesis"], ru: ["Применяется к", "Имеет гипотезу"] },
      },
      {
        relation: "has-statement",
        to: "statement",
        labels: { en: ["Has statement", "Statement for"], ru: ["Имеет утверждение", "Утверждение для"] },
      },
    ] as const,
    out: ["has-statement", "refines", "appliesTo", "dependsOn"],
    in: ["verifies", "documents", "refines", "leads-to", "investigates"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "statement", format: "markdown" },
      { field: "successCriterion", format: "markdown" },
      { field: "result", format: "markdown" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [
      { field: "statement", kind: "field" },
      { field: "successCriterion", kind: "field" },
      { field: "result", kind: "field" },
    ],
    requiredRelations: [
      { relation: "appliesTo", targets: ["product", "goal"], count: 1, minCount: true, requiredFor: ["active"] },
    ],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable hypothesis ID.",
          title: "Name the change and the expected effect.",
          statement: "State who is affected and predict what will change.",
          successCriterion: "Set a threshold, comparison and observation window before testing.",
          result: "Record the observed outcome and link the evidence.",
        },
        avoid: [
          "Keep early suggestions as ideas until you can state a testable prediction.",
          "Weak hypothesis: “A preview will improve onboarding” leaves success undefined.",
        ],
        example:
          "For first-time CSV importers, a preview will reduce mapping errors from 20% to 10% over a two-week pilot.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код гипотезы.",
          title: "Назовите изменение и ожидаемый эффект.",
          statement: "Укажите, кого затронет изменение и какой эффект вы ожидаете.",
          successCriterion: "До проверки задайте порог, базу сравнения и период наблюдения.",
          result: "Запишите наблюдаемый результат и приложите ссылку на данные.",
        },
        avoid: [
          "Оставляйте предложение в идеях, пока для него нельзя сформулировать проверяемый прогноз.",
          "Слабая гипотеза: «Предпросмотр улучшит первое знакомство с продуктом» не определяет успех.",
        ],
        example:
          "За две недели пилота предпросмотр снизит долю ошибок сопоставления колонок с 20 до 10% у тех, кто впервые импортирует CSV.",
      },
    },
  },
} as const;
