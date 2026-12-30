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
  keyEdge: {
    role: "code.test-case-file",
    relationType: "code.test-case-file",
    side: "from",
    target: "file",
  },
  relations: {
    out: ["checks", "verifies", "hasTestCase", "partOf", "code.test-case-file"],
    in: ["hasTest", "partOf", "test-result-test"],
    keyOnly: ["test-result-test"],
    endpoints: {
      verifies: [
        ["acceptance-criterion", "requirement", "test-case"],
        [
          "requirement",
          "use-case",
          "rule",
          "statement",
          "adr",
          "task",
          "milestone",
          "component",
          "contract",
          "api-operation",
          "service",
          "module",
          "user-story",
          "hypothesis",
        ],
      ],
      checks: [["test-case"], ["acceptance-criterion"]],
      "code.test-case-file": [["test-case"], ["file"]],
      "test-result-test": [["test-result"], ["test-case"]],
    },
  },
} as const;
