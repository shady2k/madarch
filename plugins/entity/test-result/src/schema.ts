import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "test-result",
  sources: ["istqb.glossary.test-result"],
  catalogId: "istqb.test-result",
  kind: "istqb.test-result",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "executedAt",
  summaryField: "outcome",
  fields: {
    outcome: {
      type: "text",
      nullable: true,
    },
    executedAt: {
      type: "timestamp",
    },
    duration: {
      type: "integer",
      nullable: true,
    },
  },
  key: ["executedAt"],
  keyEdge: {
    role: "test-result-test",
    relationType: "test-result-test",
    side: "from",
    target: "test-case",
  },
  relations: {
    exact: [
      {
        relation: "test-result-test",
        to: "test-case",
        labels: { en: ["Result of test", "Has test result"], ru: ["Результат теста", "Имеет результат теста"] },
      },
    ],
    out: ["partOf", "evidences", "test-result-test"],
    in: ["hasPart", "evidences"],
  },
} as const;
