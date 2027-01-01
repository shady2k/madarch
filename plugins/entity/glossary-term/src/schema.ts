import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: [internalEntityCatalogSource],
  prefix: "glossary-term",
  catalogId: "local.glossary-term",
  kind: "doc.term",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "GT",
  titleField: "name",
  summaryField: "definition",
  fields: {
    name: {
      type: "text",
    },
    definition: {
      type: "text",
    },
    synonyms: {
      type: "text-list",
      nullable: true,
    },
    context: {
      type: "text",
      nullable: true,
    },
    ambiguous: {
      type: "text",
      nullable: true,
    },
    identifier: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      values: ["active", "deprecated"],
    },
  },
  key: ["identifier"],
  relations: {
    acyclic: ["partOf"],
    out: ["has-statement", "defines", "partOf", "implements", "describes", "documents", "relatesTo"],
    in: ["uses", "defines", "documents", "describes", "refines", "partOf", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "definition", format: "markdown" },
      { field: "context", format: "markdown" },
      { field: "ambiguous", format: "markdown" },
      { field: "synonyms", format: "plain" },
    ],
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          identifier: "Assign a stable ID for this meaning.",
          name: "Use the preferred term in the domain.",
          definition: "State the meaning in one sentence and distinguish nearby concepts.",
          status: "Mark the term as active or deprecated.",
          context: "Name the domain or workflow in which the definition applies.",
          synonyms: "List alternative names that carry the same meaning.",
        },
        avoid: [
          "Keep business obligations in requirements. A glossary entry defines vocabulary.",
          "Weak definition: “An import batch is a batch for import” repeats the term.",
        ],
        example: "Import batch — the set of rows accepted from one uploaded file in a single import run.",
      },
      ru: {
        hints: {
          identifier: "Задайте постоянный код для этого значения.",
          name: "Укажите предпочтительный термин предметной области.",
          definition: "Объясните значение одним предложением и обозначьте границу со смежными понятиями.",
          status: "Отметьте, действует термин или устарел.",
          context: "Укажите область или процесс, где применимо определение.",
          synonyms: "Перечислите альтернативные названия с тем же смыслом.",
        },
        avoid: [
          "Обязательства фиксируйте в требованиях. Статья глоссария определяет значение термина.",
          "Слабое определение: «Пакет импорта — это пакет для импорта» повторяет термин.",
        ],
        example: "Пакет импорта — строки из одного загруженного файла, принятые за один запуск импорта.",
      },
    },
  },
  grounding: {
    blocks: [
      { field: "definition", kind: "field" },
      { field: "context", kind: "field" },
      { field: "ambiguous", kind: "field" },
      { field: "synonyms", kind: "text-list" },
    ],
  },
} as const;
