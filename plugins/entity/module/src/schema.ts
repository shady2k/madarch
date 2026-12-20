export const schema = {
  prefix: "module",
  catalogId: "local.module",
  kind: "code.module",
  title: "Module",
  menu: "Modules",
  titleField: "name",
  fields: {
    name: {
      type: "text",
    },
    responsibility: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["contains", "dependsOn", "providesApi", "consumesApi", "code.module.contains", "code.module-folder"],
    in: ["partOf", "code.module.contains", "component.implemented-by"],
    endpoints: {
      "code.module-folder": [["module"], ["directory"]],
    },
  },
} as const;
