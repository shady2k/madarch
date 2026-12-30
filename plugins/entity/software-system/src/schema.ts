import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "software-system",
  sources: ["c4.abstractions"],
  catalogId: "c4.software-system",
  kind: "c4.software-system",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: { type: "text" },
    description: { type: "text", nullable: true },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name the system as its users know it.",
          description:
            "State who uses the system, what it enables, what it owns, and which external systems it relies on.",
        },
        avoid: [
          "Do not promote each internal module to a separate system.",
          "Do not draw an external provider inside the system boundary.",
        ],
        example:
          "My Meetings helps members organise and join interest-group meetings. Mail delivery and payment processing are external integrations, not part of the system boundary.",
      },
      ru: {
        hints: {
          name: "Назовите систему так, как её знают пользователи.",
          description:
            "Укажите, для кого и зачем нужна система, что входит в её границу и с какими внешними системами она взаимодействует.",
        },
        avoid: [
          "Не объявляйте каждый внутренний модуль отдельной системой.",
          "Не помещайте внешнего провайдера внутрь границы системы.",
        ],
        example:
          "My Meetings помогает участникам организовывать и посещать встречи по интересам. Доставка почты и обработка платежей — внешние интеграции, а не части системы.",
      },
    },
  },
  key: ["name"],
  unscopedKey: true,
  keyEdge: {
    role: "product",
    relationType: "hasSystem",
    side: "to",
    target: "product",
    optional: true,
    requiredForFill: true,
    linkable: true,
  },
  relations: {
    exact: [
      {
        relation: "software-system.contains",
        to: "software-system",
        labels: {
          en: ["Contains", "Contained in"],
          ru: ["Содержит", "Входит в систему"],
        },
      },
      {
        relation: "architecture.serves-domain",
        to: "domain",
        labels: {
          en: ["Serves domain", "Served by system"],
          ru: ["Обслуживает домен", "Обслуживается системой"],
        },
      },
    ],
    out: ["hasPart", "partOf", "software-system.contains", "architecture.serves-domain"],
    in: [
      "partOf",
      "hasPart",
      "software-system.contains",
      "describes",
      "documents",
      "doc.use-case-system",
      "arc42.runtime-scenario-system",
      "doc.adr-system",
      "hasSystem",
      "service-system",
      "affects",
      "known-issue-scope",
    ],
    keyOnly: ["doc.use-case-system", "arc42.runtime-scenario-system"],
    endpoints: {
      "doc.use-case-system": [["use-case"], ["software-system"]],
      "arc42.runtime-scenario-system": [["runtime-scenario"], ["software-system"]],
      "doc.adr-system": [["adr"], ["software-system"]],
      hasSystem: [["product"], ["software-system"]],
      "known-issue-scope": [["known-issue"], ["product", "software-system"]],
    },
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
