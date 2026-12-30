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
    exact: [
      {
        relation: "supports",
        to: "use-case",
        labels: { en: ["Supports", "Supported by"], ru: ["Поддерживает", "Поддерживается"] },
      },
      {
        relation: "usesComponent",
        to: "ui-component",
        labels: { en: ["Uses component", "Used in"], ru: ["Использует компонент", "Используется в"] },
      },
    ],
    out: ["supports", "usesComponent", "partOf", "documents"],
    in: ["hasPart", "documents", "refines", "targets", "design.frame-screen"],
    endpoints: {
      targets: [["review-finding"], ["pull-request", "design-frame", "screen", "file"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable screen ID.",
          name: "Name this view by the task the user performs there.",
          route: "Record the route if the view has its own address.",
          summary: "Describe the screen’s purpose. Link the use cases it supports and the components it uses.",
          doopUrl: "Link to the corresponding Doop frame when available.",
        },
        avoid: [
          "Capture reusable controls as UI components and link them from the screen.",
          "Weak screen: “Primary button” names a control and omits the surrounding task.",
        ],
        example:
          "CSV import review (/imports/review) shows sample rows and allows analysts to correct mappings before saving.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код экрана.",
          name: "Назовите экран по задаче, которую здесь выполняет пользователь.",
          route: "Укажите маршрут, если у экрана есть собственный адрес.",
          summary: "Опишите назначение экрана. Свяжите его с поддерживаемыми сценариями и используемыми компонентами.",
          doopUrl: "Если есть макет Doop, укажите ссылку на соответствующий фрейм.",
        },
        avoid: [
          "Переиспользуемые элементы оформляйте как компоненты интерфейса и связывайте их с экраном.",
          "Слабое описание экрана: «Основная кнопка» называет элемент управления и упускает задачу пользователя.",
        ],
        example:
          "Проверка импорта CSV (/imports/review) показывает образец строк и позволяет аналитику исправить сопоставление до сохранения.",
      },
    },
  },
  grounding: {
    blocks: [{ field: "summary", kind: "field" }],
  },
} as const;
