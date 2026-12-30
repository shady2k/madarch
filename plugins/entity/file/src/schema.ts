import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: ["spdx.3.0.1.file"],
  prefix: "file",
  catalogId: "spdx.file",
  kind: "code.file",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "path",
  fields: {
    path: {
      type: "path",
    },
    mode: {
      type: "text",
      nullable: true,
      technical: true,
    },
    blob: {
      type: "text",
      nullable: true,
      technical: true,
    },
    bytes: {
      type: "bigint",
      nullable: true,
    },
    form: {
      type: "text",
      nullable: true,
    },
    lines: {
      type: "bigint",
      nullable: true,
    },
    language: {
      type: "text",
      nullable: true,
    },
    languages: {
      type: "text-list",
      nullable: true,
    },
    class: {
      type: "text",
      nullable: true,
    },
    last_change: {
      type: "timestamp",
      nullable: true,
    },
    commit_count: {
      type: "integer",
      nullable: true,
    },
    added_at: {
      type: "timestamp",
      nullable: true,
    },
    removed_at: {
      type: "timestamp",
      nullable: true,
      technical: true,
    },
  },
  key: ["path"],
  pathProjection: { path: "path", measures: ["lines", "bytes"] },
  keyEdge: {
    role: "code.file-repository",
    relationType: "code.file-repository",
    side: "from",
    target: "repository",
  },
  relations: {
    out: ["contains", "imports", "code.writes-table", "code.file-repository"],
    in: [
      "enforced-by",
      "realises",
      "targets",
      "partOf",
      "imports",
      "30",
      "90",
      "365",
      "code.contains",
      "code.symbol-file",
      "code.test-case-file",
      "commit",
    ],
    keyOnly: ["code.symbol-file", "code.test-case-file"],
    endpoints: {
      realises: [["ui-component"], ["file", "module"]],
      "enforced-by": [["rule"], ["file", "symbol"]],
      targets: [["review-finding"], ["pull-request", "design-frame", "screen", "file"]],
      "code.contains": [
        ["repository", "directory"],
        ["directory", "file", "gitlink"],
      ],
      "code.symbol-file": [["symbol"], ["file"]],
      "code.test-case-file": [["test-case"], ["file"]],
      "code.writes-table": [["file", "symbol"], ["table"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
