import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: ["c4.abstractions"],
  prefix: "service",
  catalogId: "c4.container",
  kind: "code.service",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "purpose",
  titleField: "name",
  fields: {
    name: {
      type: "text",
    },
    path: {
      type: "path",
      nullable: true,
    },
    language: {
      type: "text",
      nullable: true,
    },
    frameworks: {
      type: "text-list",
      nullable: true,
    },
    runtime: {
      type: "text",
      nullable: true,
    },
    purpose: {
      type: "text",
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name an independently deployable unit (C4 container) owned by this product.",
          purpose: "State the core responsibility, callers, and data or events this service owns.",
          runtime: "Record the execution runtime (e.g. Node 22, Bun 1.2, JVM 21).",
          path: "Point to the service root directory in the repository when it lives in-repo.",
        },
        avoid: [
          "Do not model an internal module or class as a service — use component inside the service.",
          "Do not model third-party systems you do not deploy — use external-system.",
          "Do not leave purpose empty or repeat only the service name.",
        ],
        example:
          "Good: billing-api — processes invoices and payment webhooks (runtime: Bun 1.2, path: apps/billing). Bad: InvoiceValidator class or Stripe.",
      },
      ru: {
        hints: {
          name: "Назовите самостоятельно развёртываемый юнит (контейнер C4) нашего продукта.",
          purpose: "Опишите основную ответственность, клиентов и данные или события во владении сервиса.",
          runtime: "Укажите среду исполнения (например, Node 22, Bun 1.2, JVM 21).",
          path: "Укажите корневой каталог сервиса в репозитории, если код находится здесь.",
        },
        avoid: [
          "Не заводите внутренние модули и классы как service — для них есть component внутри сервиса.",
          "Не описывайте здесь чужие системы вне вашего деплоя — используйте external-system.",
          "Не оставляйте purpose пустым и не дублируйте в нём имя сервиса.",
        ],
        example:
          "Хорошо: billing-api — обрабатывает счета и вебхуки оплат (runtime: Bun 1.2, path: apps/billing). Плохо: класс InvoiceValidator или Stripe.",
      },
    },
  },
  key: ["name"],
  relations: {
    exact: [
      {
        relation: "container.contains-component",
        to: "component",
        labels: {
          en: ["Contains component", "Incoming: Contains component"],
          ru: ["Содержит компонент", "Входящая: Содержит компонент"],
        },
      },
      {
        relation: "code.service.contains",
        to: "service",
        labels: {
          en: ["Service contains", "Contained in service"],
          ru: ["Сервис содержит", "Входит в сервис"],
        },
      },
      {
        relation: "service-system",
        to: "software-system",
        labels: {
          en: ["System", "Contains service"],
          ru: ["Система", "Содержит сервис"],
        },
      },
    ],
    out: [
      "contains",
      "providesApi",
      "consumesApi",
      "publishes",
      "subscribes",
      "dependsOn",
      "ownedBy",
      "code.service.contains",
      "container.contains-component",
      "service-system",
      "has-statement",
    ],
    in: ["verifies", "partOf", "code.service.contains"],
    keyOnly: ["container.contains-component"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "purpose", format: "markdown" }],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [{ field: "purpose", kind: "field" }],
    requiredRelations: [
      { relation: "service-system", targets: ["software-system"], count: 1, minCount: true, requiredFor: ["fill"] },
    ],
  },
} as const;
