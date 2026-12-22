import { locales, t } from "./messages.ts";

const BLOCK_OWNERS = [
  "component",
  "adr",
  "requirement",
  "use-case",
  "milestone",
  "open-question",
  "rule",
  "diagram",
  "glossary-term",
  "task",
  "person",
  "document",
  "environment",
  "deployment",
  "host",
  "service",
  "repository",
  "directory",
  "file",
  "module",
  "symbol",
  "database",
  "table",
] as const;

export const schema = {
  prefix: "block",
  catalogId: "local.block",
  kind: "doc.block",
  title: t("title"),
  menu: t("menu"),
  locales,
  idPrefix: "block-",
  titleField: "title",
  fields: {
    name: {
      type: "text",
    },
    title: {
      type: "text",
    },
  },
  key: ["name"],
  relations: {
    out: ["has-statement"],
    in: ["has-block"],
    endpoints: {
      "has-block": [BLOCK_OWNERS, ["block"]],
      "has-statement": [["block"], ["statement"]],
    },
  },
} as const;
