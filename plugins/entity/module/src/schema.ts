import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "module",
  catalogId: "local.module",
  kind: "code.module",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "module-",
  summaryField: "responsibility",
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
      "component.implemented-by": [["component"], ["module"]],
      "code.module-folder": [["module"], ["directory"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
