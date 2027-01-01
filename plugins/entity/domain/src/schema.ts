import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "domain",
  sources: ["backstage.catalog.system-model"],
  catalogId: "backstage.domain",
  kind: "backstage.domain",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: { type: "text" },
    description: { type: "text", nullable: true },
    type: { type: "value-set-value", nullable: true, values: ["core", "supporting", "generic"] },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name the area of human activity, not a software module.",
          description: "Describe what people do, which concepts they use, and what rules govern their work.",
        },
        avoid: [
          "Do not derive the domain boundary from code folders.",
          "Do not equate the whole domain with one bounded context.",
        ],
        example:
          "My Meetings: people form interest groups, organise meetings, and choose which ones to attend; meetings need at least one host.",
      },
      ru: {
        hints: {
          name: "Назовите область деятельности людей, а не модуль программы.",
          description: "Опишите задачи людей, используемые понятия и правила работы.",
        },
        avoid: [
          "Не проводите границу области по папкам кода.",
          "Не подменяйте всю область одним ограниченным контекстом.",
        ],
        example:
          "My Meetings: люди объединяются по интересам, организуют встречи и выбирают, какие посетить; у каждой встречи должен быть хотя бы один ведущий.",
      },
    },
  },
  key: ["name"],
  relations: {
    exact: [
      {
        relation: "domain.contains",
        to: "domain",
        labels: {
          en: ["Contains subdomain", "Part of domain"],
          ru: ["Содержит поддомен", "Входит в домен"],
        },
      },
    ],
    out: ["has-statement", "contains", "uses", "domain.contains"],
    in: ["domain.contains", "architecture.serves-domain", "partOf", "ddd.context-domain"],
    keyOnly: ["ddd.context-domain"],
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
