import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "user-story",
  sources: ["istqb.glossary.user-story"],
  catalogId: "local.user-story",
  kind: "doc.user-story",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "US",
  titleField: "title",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    asA: {
      type: "text",
      nullable: true,
    },
    iWant: {
      type: "text",
      nullable: true,
    },
    soThat: {
      type: "text",
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["draft", "planned", "active", "in_progress", "done", "archived", "cancelled"],
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    exact: [
      { relation: "partOf", to: "product", labels: { en: ["Part of", "Contains"], ru: ["Часть", "Содержит"] } },
      { relation: "partOf", to: "software-system", labels: { en: ["Part of", "Contains"], ru: ["Часть", "Содержит"] } },
      {
        relation: "forPersona",
        to: "persona",
        labels: { en: ["For persona", "Stories for persona"], ru: ["Для персоны", "Истории персоны"] },
      },
    ],
    out: ["partOf", "refines", "forPersona", "has-statement"],
    in: ["verifies", "documents", "implements", "refines"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "asA", format: "markdown" },
      { field: "iWant", format: "markdown" },
      { field: "soThat", format: "markdown" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [
      { field: "summary", kind: "field" },
      { field: "asA", kind: "field" },
      { field: "iWant", kind: "field" },
      { field: "soThat", kind: "field" },
    ],
    requiredRelations: [
      {
        relation: "partOf",
        targets: ["product", "software-system"],
        count: 1,
        minCount: true,
        requiredFor: ["active"],
      },
    ],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable story ID.",
          title: "Give the need a short name in the user’s language.",
          asA: "Identify the role or link an existing persona.",
          iWant: "Describe what the user needs to do.",
          soThat: "Explain the value they get from doing it.",
        },
        avoid: [
          "Use a use case for the sequence of interactions and alternative flows.",
          "Weak story: “As a user, I want a green button” gives no context or benefit.",
        ],
        example:
          "As a data analyst, I want to preview imported rows so I can spot incorrect column mappings before saving.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код истории.",
          title: "Кратко назовите потребность словами пользователя.",
          asA: "Укажите роль или свяжите историю с существующей персоной.",
          iWant: "Опишите, что пользователю нужно сделать.",
          soThat: "Объясните, какую пользу он получит.",
        },
        avoid: [
          "Шаги взаимодействия и альтернативные ветки описывайте в сценарии использования.",
          "Слабая история: «Как пользователь, хочу зелёную кнопку» не объясняет ни контекст, ни пользу.",
        ],
        example:
          "Как аналитик данных, я хочу увидеть предпросмотр строк перед импортом, чтобы заметить ошибки сопоставления колонок до сохранения.",
      },
    },
  },
} as const;
