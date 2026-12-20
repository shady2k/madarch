export const schema = {
  prefix: "rule",
  catalogId: "local.rule",
  kind: "arch.rule",
  title: "Architectural Rule",
  menu: "Architectural Rules",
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
    in: ["decides", "describes", "documents"],
    endpoints: {
      "based-on": [["rule"], ["adr"]],
      "enforced-by": [["rule"], ["file", "symbol"]],
      partOf: [["rule"], ["milestone"]],
    },
  },
} as const;
