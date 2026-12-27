import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  prefix: "table",
  catalogId: "local.table",
  kind: "code.table",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  fields: {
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
    out: ["contains", "code.table-database"],
    in: ["partOf", "code.reads-table", "code.writes-table"],
    endpoints: {
      "code.reads-table": [["symbol"], ["table"]],
      "code.writes-table": [["file", "symbol"], ["table"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
