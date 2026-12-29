import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: ["c4.abstractions"],
  prefix: "symbol",
  catalogId: "local.code-symbol",
  kind: "code.symbol",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "qualified_name",
  titleField: "name",
  fields: {
    code: { type: "text", nullable: true },
    name: {
      type: "text",
    },
    symbol_kind: {
      type: "text",
      nullable: true,
    },
    qualified_name: {
      type: "text",
      nullable: true,
    },
    type_text: {
      type: "text",
      nullable: true,
    },
    language: {
      type: "text",
      nullable: true,
    },
    exported: {
      type: "boolean",
      nullable: true,
    },
    abstract: {
      type: "boolean",
      nullable: true,
    },
    test: {
      type: "boolean",
      nullable: true,
    },
    line_start: {
      type: "integer",
      nullable: true,
    },
    line_end: {
      type: "integer",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "code.symbol-file",
    relationType: "code.symbol-file",
    side: "from",
    target: "file",
  },
  relations: {
    out: [
      "partOf",
      "defines",
      "code.calls",
      "code.calls-remote",
      "code.inherits",
      "code.implements",
      "contains",
      "code.reads-table",
      "code.writes-table",
      "code.symbol-file",
    ],
    in: ["enforced-by", "partOf", "code.calls", "code.inherits", "code.implements", "code.references"],
    endpoints: {
      "enforced-by": [["rule"], ["file", "symbol"]],
      "code.symbol-file": [["symbol"], ["file"]],
      "code.reads-table": [["symbol"], ["table"]],
      "code.writes-table": [["file", "symbol"], ["table"]],
    },
  },
  presentation: {
    version: "1.0.0",
    bodyFields: [{ field: "code", format: "code", languageField: "language" }],
    acceptsBlocks: true,
  },
} as const;
