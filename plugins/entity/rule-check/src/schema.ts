import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "rule-check",
  catalogId: "local.rule-check",
  kind: "arch.rule-check",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "rcheck-",
  titleField: "checkedAt",
  summaryField: "outcome",
  fields: {
    ruleVersion: {
      type: "integer",
    },
    checkedAt: {
      type: "timestamp",
    },
    outcome: {
      type: "value-set-value",
      values: ["passed", "failed", "error", "skipped"],
    },
    details: {
      type: "text",
      nullable: true,
    },
    checkerRevision: {
      type: "text",
      nullable: true,
    },
  },
  key: ["checkedAt"],
  keyEdge: {
    role: "rule-check-rule",
    relationType: "rule-check-rule",
    side: "from",
    target: "rule",
  },
  relations: {
    out: ["rule-check-rule"],
    in: [],
    endpoints: {
      "rule-check-rule": [["rule-check"], ["rule"]],
    },
  },
} as const;
