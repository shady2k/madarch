import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  prefix: "database",
  sources: ["postgresql.documentation"],
  catalogId: "local.database",
  kind: "code.database",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "dbms",
  titleField: "name",
  fields: {
    erDiagram: { type: "text", nullable: true },

    name: {
      type: "text",
    },
    migrations: {
      type: "text",
      sourceFile: "comma-list",
    },
    dbms: {
      type: "text",
      nullable: true,
    },
    path: {
      type: "path",
      sourceFile: "single",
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
  presentation: { version: "1.0.0", acceptsBlocks: true, bodyFields: [{ field: "erDiagram", format: "mermaid" }] },
} as const;
