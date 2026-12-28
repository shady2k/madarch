import { locales, t } from "./messages.ts";

const verifiableTargets = [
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
] as const;

export const schema = {
  dag: "dependencies",
  prefix: "acceptance-criterion",
  sources: ["istqb.glossary.acceptance-criteria"],
  catalogId: "istqb.acceptance-criterion",
  kind: "istqb.acceptance-criterion",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "AC",
  titleField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    statement: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["verifies"],
    in: ["checks"],
    required: {
      verifies: { target: verifiableTargets, count: 1 },
    },
    endpoints: {
      checks: [["test-case"], ["acceptance-criterion"]],
      verifies: [["acceptance-criterion"], [...verifiableTargets]],
    },
  },
} as const;
