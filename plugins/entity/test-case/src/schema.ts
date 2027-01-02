import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "test-case",
  sources: ["istqb.glossary.test-case"],
  catalogId: "istqb.test-case",
  kind: "code.test-case",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "path",
  fields: {
    name: {
      type: "text",
    },
    test_kind: {
      type: "text",
      nullable: true,
    },
    framework: {
      type: "text",
      nullable: true,
    },
    language: {
      type: "text",
      nullable: true,
    },
    path: {
      type: "path",
      sourceFile: "single",
      nullable: true,
    },
    skipped: {
      type: "boolean",
      nullable: true,
    },
    skip_reason: {
      type: "text",
      nullable: true,
    },
    suite: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  structuralGrounding: true,
  keyEdge: {
    role: "code.test-case-file",
    relationType: "code.test-case-file",
    side: "from",
    target: "file",
  },
  relations: {
    exact: [
      {
        relation: "checks",
        to: "acceptance-criterion",
        labels: { en: ["Checks criterion", "Checked by test"], ru: ["Проверяет критерий", "Проверяется тестом"] },
      },
      {
        relation: "verifies",
        to: "requirement",
        labels: {
          en: ["Verifies requirement", "Verified by test"],
          ru: ["Проверяет требование", "Проверяется тестом"],
        },
      },
      {
        relation: "code.test-case-file",
        to: "file",
        labels: { en: ["Defined in file", "Defines test case"], ru: ["Определён в файле", "Определяет тест"] },
      },
    ],
    out: ["checks", "verifies", "hasTestCase", "partOf", "code.test-case-file"],
    in: ["hasTest", "partOf", "test-result-test"],
    keyOnly: ["test-result-test"],
  },
} as const;
