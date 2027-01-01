import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "rule",
  catalogId: "local.rule",
  kind: "arch.rule",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "rule-",
  summaryField: "rationale",
  titleField: "title",
  authoringGuide: "Provide a short title separately from the full rule statement.",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
      nullable: true,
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
    in: ["decides", "describes", "documents", "rule-check-rule"],
    keyOnly: ["rule-check-rule"],
    endpoints: {
      "based-on": [["rule"], ["adr"]],
      "enforced-by": [["rule"], ["file", "symbol"]],
      partOf: [["rule"], ["milestone"]],
      "rule-check-rule": [["rule-check"], ["rule"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "statement", format: "text" }],
  },
} as const;
