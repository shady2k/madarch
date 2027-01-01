import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "crosscutting-concept",
  sources: ["arc42.crosscutting-concepts"],
  catalogId: "arc42.crosscutting-concept",
  kind: "arc42.crosscutting-concept",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: { type: "text" },
    description: { type: "text", nullable: true },
    category: { type: "text", nullable: true },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name the recurring technical concern.",
          description: "Describe the common mechanism, where it applies, and any exceptions.",
        },
        avoid: [
          "Do not turn a one-off failure in one component into a crosscutting concept.",
          "Do not name an approach without explaining how it works.",
        ],
        example:
          "docToolchain CLI: tasks raise typed errors with recovery guidance; the common handler prints the guidance and maps error types to exit codes, reserving stack traces for bugs.",
      },
      ru: {
        hints: {
          name: "Назовите общую техническую задачу.",
          description: "Опишите единый механизм, где он действует и какие есть исключения.",
        },
        avoid: [
          "Не превращайте единичный сбой компонента в сквозную концепцию.",
          "Не называйте подход без объяснения механизма.",
        ],
        example:
          "CLI docToolchain: задачи передают типизированные ошибки с подсказкой по исправлению; общий обработчик выводит подсказку и выбирает код завершения, оставляя трассировку стека только для дефектов.",
      },
    },
  },
  key: ["name"],
  relations: {
    out: ["has-statement", "appliesTo", "partOf"],
    in: ["appliesTo", "hasPart", "documents"],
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
