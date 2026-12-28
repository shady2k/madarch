import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "host",
  sources: ["c4.deployment-node"],
  catalogId: "c4.deployment-node",
  kind: "ops.host",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "role",
  titleField: "name",
  fields: {
    name: {
      type: "text",
    },
    kind: {
      type: "value-set-value",
      nullable: true,
    },
    address: {
      type: "text",
      nullable: true,
    },
    role: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    region: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["hosts", "hasHost", "partOf", "contains", "ownedBy"],
    in: ["hostedOn", "hasHost", "partOf", "contains", "owns", "describes", "documents"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
