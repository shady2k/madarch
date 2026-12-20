export const schema = {
  prefix: "milestone",
  catalogId: "local.milestone",
  kind: "milestone",
  title: "Milestone",
  menu: "Milestones",
  titleField: "name",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    target_date: {
      type: "timestamp",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    criterion: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["work-executor", "parent", "blocks", "hasPart", "work.depends-on"],
    in: [
      "appliesTo",
      "work-reservation-root",
      "work-reservation-member",
      "work-order-exception-task",
      "parent",
      "blocks",
      "partOf",
      "work.depends-on",
    ],
  },
} as const;
