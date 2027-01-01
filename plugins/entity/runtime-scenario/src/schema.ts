import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "runtime-scenario",
  sources: ["arc42.runtime-view"],
  catalogId: "arc42.runtime-scenario",
  kind: "arc42.runtime-scenario",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: {
      type: "text",
    },
    trigger: {
      type: "text",
      nullable: true,
    },
    description: {
      type: "text",
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name one concrete runtime flow.",
          trigger: "State what starts the flow and what must already be true.",
          description: "Put exchanges in order: sender, receiver, action or message, and outcome.",
        },
        avoid: [
          "Do not give only a list of components.",
          "Do not list only user actions; show interactions inside the system and across its boundary.",
        ],
        example:
          "docToolchain: after HTML generation, dtcw starts publishToConfluence; the script loads config and HTML, then ConfluenceService uses a client to publish the pages to Confluence.",
      },
      ru: {
        hints: {
          name: "Назовите один конкретный поток выполнения.",
          trigger: "Укажите событие, запускающее сценарий, и необходимые предусловия.",
          description: "Опишите взаимодействия по порядку: отправитель, получатель, действие или сообщение и итог.",
        },
        avoid: [
          "Не ограничивайтесь перечнем компонентов.",
          "Не перечисляйте только действия пользователя: покажите обмены внутри системы и за её границей.",
        ],
        example:
          "docToolchain: после генерации HTML dtcw запускает publishToConfluence; скрипт читает конфигурацию и HTML, затем ConfluenceService через клиент публикует страницы в Confluence.",
      },
    },
  },
  key: ["name"],
  keyEdge: {
    role: "software-system",
    relationType: "arc42.runtime-scenario-system",
    side: "from",
    target: "software-system",
    optional: true,
    requiredForFill: true,
  },
  relations: {
    exact: [
      {
        relation: "implements",
        to: "use-case",
        labels: { en: ["Implements", "Implemented by"], ru: ["Реализует", "Реализуется"] },
      },
      {
        relation: "arc42.runtime-scenario-system",
        to: "software-system",
        labels: {
          en: ["Belongs to software system", "Has runtime scenario"],
          ru: ["Принадлежит программной системе", "Содержит сценарий выполнения"],
        },
      },
    ],
    out: ["has-statement", "realises", "implements", "arc42.runtime-scenario-system"],
    in: ["documents", "defines", "scenario-step-scenario"],
    keyOnly: ["scenario-step-scenario"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "description", kind: "field" }],
  },
} as const;
