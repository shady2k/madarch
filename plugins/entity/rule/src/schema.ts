import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  sources: [internalEntityCatalogSource],
  prefix: "rule",
  catalogId: "local.rule",
  kind: "arch.rule",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "RULE",
  summaryField: "rationale",
  titleField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    statement: {
      type: "text",
    },
    rationale: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      values: ["active", "retired"],
    },
  },
  key: ["identifier"],
  relations: {
    out: ["based-on", "enforced-by", "partOf", "appliesTo"],
    in: ["verifies", "decides", "describes", "documents", "rule-check-rule"],
    keyOnly: ["rule-check-rule"],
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
      "based-on": [["rule"], ["adr"]],
      "enforced-by": [["rule"], ["file", "symbol"]],
      partOf: [["rule"], ["milestone"]],
      "rule-check-rule": [["rule-check"], ["rule"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "rationale", format: "markdown" }],
  },
} as const;
