export const schema = {
  prefix: "environment",
  catalogId: "local.deployment-environment",
  kind: "ops.environment",
  title: "Environment",
  menu: "Environments",
  titleField: "name",
  fields: {
    name: {
      type: "text",
    },
    url: {
      type: "text",
      nullable: true,
    },
    type: {
      type: "value-set-value",
      values: ["local", "staging", "prod"],
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["hostedOn", "hasHost", "runs", "ownedBy", "contains", "dependsOn"],
    in: ["deployedTo", "hosts", "hasHost", "owns", "partOf", "describes", "documents", "contains"],
    keyOnly: ["deployedTo"],
  },
} as const;
