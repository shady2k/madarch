import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "database",
  catalogId: "local.database",
  kind: "code.database",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "database-",
  summaryField: "dbms",
  titleField: "name",
  fields: {
    name: {
      type: "text",
    },
    migrations: {
      type: "text",
    },
    dbms: {
      type: "text",
      nullable: true,
    },
    path: {
      type: "path",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "code.database-repository",
    relationType: "code.database-repository",
    side: "from",
    target: "repository",
    optional: true,
    requiredForFill: true,
  },
  relations: {
    out: ["contains", "ownedBy", "code.database-repository"],
    in: ["dependsOn", "partOf", "code.table-database"],
    keyOnly: ["code.table-database"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
