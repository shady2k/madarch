import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "rule-check",
  sources: [internalEntityCatalogSource],
  catalogId: "local.rule-check",
  kind: "arch.rule-check",
  title: t("title"),
  locales,
  menu: t("menu"),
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
    exact: [
      {
        relation: "rule-check-rule",
        to: "rule",
        labels: {
          en: ["Check of rule", "Rule checks"],
          ru: ["Проверка правила", "Проверки правила"],
        },
      },
    ],
    out: ["rule-check-rule"],
    in: [],
    endpoints: {},
  },
} as const;
