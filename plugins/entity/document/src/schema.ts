import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: ["diataxis.framework"],
  prefix: "document",
  catalogId: "local.document",
  kind: "doc.document",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "DOC",
  summaryField: "content",
  titleField: "title",
  fields: {
    identifier: {
      type: "text",
    },
    kind: {
      type: "value-set-value",
      values: ["overview", "guide", "runbook", "note"],
    },
    title: {
      type: "text",
      translatable: true,
    },
    content: {
      type: "text",
      translatable: true,
    },
    commands: {
      type: "text-list",
      nullable: true,
    },
    path: {
      type: "path",
      sourceFile: "single",
      nullable: true,
    },
    sourceLineStart: { type: "integer", nullable: true },
    sourceRef: {
      type: "text",
      nullable: true,
    },
    verifiedAt: {
      type: "timestamp",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    exact: [
      {
        relation: "authoredBy",
        to: "person",
        labels: { en: ["Authored by", "Author of"], ru: ["Автор", "Автор для"] },
      },
    ] as const,
    out: [
      "has-statement",
      "documents",
      "describes",
      "defines",
      "hasPart",
      "linksTo",
      "partOf",
      "uses",
      "ownedBy",
      "authoredBy",
    ],
    in: ["documents", "describes", "defines", "hasPart", "linksTo", "partOf", "authored", "owns"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "content", format: "markdown" },
      { field: "commands", format: "plain" },
    ],
  },
  grounding: {
    blocks: [
      { field: "content", kind: "field" },
      { field: "commands", kind: "text-list" },
    ],
  },
} as const;
