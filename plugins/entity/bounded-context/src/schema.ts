import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "bounded-context",
  sources: ["ddd.reference"],
  catalogId: "ddd.bounded-context",
  kind: "ddd.bounded-context",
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
          name: "Name the boundary in business terms.",
          description: "Explain where the model and vocabulary apply, and how meanings differ across the boundary.",
        },
        avoid: [
          "A code module is not evidence of a distinct model.",
          "Do not assume the same term means the same thing in two contexts.",
        ],
        example:
          "My Meetings: Meetings models attendees and hosts; Administration deals with group proposals; Payments models payers and fees.",
      },
      ru: {
        hints: {
          name: "Назовите границу в терминах предметной области.",
          description: "Объясните, где применимы модель и термины и как меняется смысл за границей.",
        },
        avoid: [
          "Само наличие модуля не доказывает, что у него своя модель.",
          "Не считайте, что одинаковое слово означает одно и то же в разных контекстах.",
        ],
        example:
          "My Meetings: в Meetings важны участники и ведущие встреч, в Administration — заявки на создание групп, а в Payments — плательщики и взносы.",
      },
    },
  },
  key: ["name"],
  legacyUnscopedId: true,
  keyEdge: {
    role: "ddd.context-domain",
    relationType: "ddd.context-domain",
    side: "from",
    target: "domain",
  },
  relations: {
    exact: [
      {
        relation: "ddd.context-domain",
        to: "domain",
        labels: {
          en: ["Domain", "Contains bounded context"],
          ru: ["Домен", "Содержит ограниченный контекст"],
        },
      },
    ],
    out: ["hasPart", "partOf", "ddd.context-domain", "has-statement"],
    in: ["partOf", "hasPart", "contains"],
    endpoints: {},
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [{ field: "description", kind: "field" }],
  },
} as const;
