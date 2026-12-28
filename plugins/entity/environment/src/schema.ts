import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "environment",
  sources: ["c4.deployment-environment"],
  catalogId: "local.deployment-environment",
  kind: "ops.environment",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "url",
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
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
