export const schema = {
  prefix: "use-case",
  catalogId: "local.use-case",
  kind: "doc.use-case",
  title: "Use cases",
  menu: "Use cases",
  titleField: "name",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    goal: {
      type: "text",
      nullable: true,
    },
    preconditions: {
      type: "text",
      nullable: true,
    },
    postconditions: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["hasPart", "realises", "refines", "partOf"],
    in: ["documents", "refines"],
  },
} as const;
