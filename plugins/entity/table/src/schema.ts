import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  prefix: "table",
  sources: ["postgresql.documentation"],
  catalogId: "local.table",
  kind: "code.table",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  fields: {
    columns: {
      recordReferences: { references: "code.references-table" },
      type: "record-list",
      nullable: true,
      recordFields: {
        name: { type: "text" },
        type: { type: "text" },
        nullable: { type: "boolean" },
        primaryKey: { type: "boolean" },
        references: { type: "text", nullable: true },
        default: { type: "text", nullable: true },
        constraints: { type: "text-list" },
      },
    },
    indexes: {
      type: "record-list",
      nullable: true,
      recordFields: {
        name: { type: "text" },
        columns: { type: "text-list" },
        unique: { type: "boolean" },
      },
    },
    erDiagram: { type: "text", nullable: true },

    name: {
      type: "text",
    },
    schema: {
      type: "text",
      nullable: true,
    },
    unsupported: {
      type: "text",
      nullable: true,
    },
    constraint: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "code.table-database",
    relationType: "code.table-database",
    side: "from",
    target: "database",
  },
  relations: {
    exact: [
      {
        relation: "code.table-database",
        to: "database",
        labels: {
          en: ["Table in database", "Has table"],
          ru: ["Таблица в базе данных", "Содержит таблицу"],
        },
      },
      {
        relation: "code.references-table",
        to: "table",
        labels: {
          en: ["References table", "Referenced by table"],
          ru: ["Ссылается на таблицу", "Используется таблицей"],
        },
      },
    ],
    out: ["code.table-database", "code.references-table"],
    in: ["code.reads-table", "code.writes-table", "code.references-table"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "erDiagram", format: "erd" },
      { field: "columns", format: "record-list" },
      { field: "indexes", format: "record-list" },
    ],
  },
} as const;
