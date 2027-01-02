import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  sources: ["opentelemetry.vcs-attributes"],
  prefix: "pull-request",
  catalogId: "local.pull-request",
  kind: "code.pull-request",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "PR",
  titleField: "title",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    number: {
      type: "integer",
      nullable: true,
    },
    title: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    url: {
      type: "text",
      nullable: true,
    },
    sourceBranch: {
      type: "text",
      nullable: true,
    },
    targetBranch: {
      type: "text",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    draft: {
      type: "boolean",
      nullable: true,
    },
  },
  key: ["identifier"],
  idempotentCreate: true,
  keyEdge: {
    role: "code.pr-repository",
    relationType: "pr-repository",
    side: "from",
    target: "repository",
  },
  relations: {
    exact: [
      {
        relation: "contains",
        to: "commit",
        labels: { en: ["Contains commit", "In pull request"], ru: ["Содержит коммит", "Входит в запрос на слияние"] },
      },
      {
        relation: "implements",
        to: "task",
        labels: { en: ["Implements", "Implemented by"], ru: ["Реализует", "Реализуется"] },
      },
      {
        relation: "pr-repository",
        to: "repository",
        labels: {
          en: ["Belongs to repository", "Has pull request"],
          ru: ["Принадлежит репозиторию", "Содержит запрос на слияние"],
        },
      },
    ],
    out: ["has-statement", "pr-repository", "implements", "contains", "documents"],
    in: ["targets", "documents"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "summary", kind: "field" }],
  },
} as const;
