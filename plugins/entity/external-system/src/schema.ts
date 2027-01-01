import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "external-system",
  sources: ["c4.abstractions"],
  catalogId: "c4.external-system",
  kind: "c4.external-system",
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
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name the third-party or sibling system outside our team’s ownership.",
          description: "State what capability our system relies on and how data crosses the boundary.",
        },
        avoid: [
          "Do not model our own deployable services or software-system here — use service or software-system.",
          "Do not treat an SDK library or npm package as an external-system.",
          "Do not document internal modules or tables of the external provider.",
        ],
        example:
          "Good: Stripe Payments — processes card charges and sends payment webhooks to the billing service. Bad: stripe-node SDK or our billing-api.",
      },
      ru: {
        hints: {
          name: "Назовите стороннюю или смежную систему вне зоны владения нашей команды.",
          description: "Опишите, какую возможность использует наша система и какие данные пересекают границу.",
        },
        avoid: [
          "Не заводите сюда свои сервисы и основную систему — для них есть service и software-system.",
          "Не записывайте SDK-библиотеку или пакет как external-system.",
          "Не детализируйте внутреннее устройство чужой системы.",
        ],
        example:
          "Хорошо: Stripe Payments — проводит списания по картам и шлёт вебхуки в billing service. Плохо: пакет stripe-node или наш billing-api.",
      },
    },
  },
  key: ["name"],
  relations: {
    exact: [
      {
        relation: "c4.uses",
        to: "external-system",
        labels: {
          en: ["Uses", "Used by"],
          ru: ["Использует", "Используется"],
        },
      },
    ],
    out: ["has-statement", "c4.uses"],
    in: ["c4.uses"],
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
