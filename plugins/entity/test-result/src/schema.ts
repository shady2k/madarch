import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "test-result",
  catalogId: "istqb.test-result",
  kind: "istqb.test-result",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "tresult-",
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
    out: ["partOf", "evidences", "test-result-test"],
    in: ["hasPart", "evidences"],
    endpoints: {
      "test-result-test": [["test-result"], ["test-case"]],
    },
  },
} as const;
