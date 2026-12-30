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
    exact: [
      {
        relation: "code.symbol-file",
        to: "file",
        labels: {
          en: ["Symbol in file", "Has symbol"],
          ru: ["Символ в файле", "Содержит символ"],
        },
      },
      {
        relation: "code.reads-table",
        to: "table",
        labels: {
          en: ["Reads table", "Read by"],
          ru: ["Читает таблицу", "Читается из"],
        },
      },
      {
        relation: "code.writes-table",
        to: "table",
        labels: {
          en: ["Writes table", "Written by"],
          ru: ["Пишет в таблицу", "Записывается из"],
        },
      },
      {
        relation: "code.calls",
        to: "symbol",
        labels: {
          en: ["Calls", "Called by"],
          ru: ["Вызывает", "Вызывается из"],
        },
      },
      {
        relation: "code.inherits",
        to: "symbol",
        labels: {
          en: ["Inherits", "Inherited by"],
          ru: ["Наследует", "Наследуется"],
        },
      },
      {
        relation: "code.implements",
        to: "symbol",
        labels: {
          en: ["Implements", "Implemented by"],
          ru: ["Реализует", "Реализуется"],
        },
      },
    ],
    out: [
      "defines",
      "code.calls",
      "code.calls-remote",
      "code.inherits",
      "code.implements",
      "code.reads-table",
      "code.writes-table",
      "code.symbol-file",
    ],
    in: ["enforced-by", "code.calls", "code.inherits", "code.implements", "code.references"],
    endpoints: {
      "enforced-by": [["rule"], ["file", "symbol"]],
    },
  },
  presentation: {
    version: "1.0.0",
    bodyFields: [{ field: "code", format: "code", languageField: "language" }],
    acceptsBlocks: true,
  },
} as const;
