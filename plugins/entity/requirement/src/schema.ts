export const schema = {
  prefix: "requirement",
  catalogId: "iso29148.requirement",
  kind: "doc.requirement",
  title: "Requirement",
  menu: "Requirements",
  titleField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    statement: {
      type: "text",
    },
    type: {
      type: "text",
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["refines", "verifies", "satisfies"],
    in: ["satisfies", "refines", "documents"],
  },
} as const;
