import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  sources: ["opentelemetry.vcs-attributes"],
  prefix: "commit",
  catalogId: "local.commit",
  kind: "code.commit",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "hash",
  summaryField: "commitSubject",
  fields: {
    hash: {
      type: "text",
    },
    algorithm: {
      type: "text",
      nullable: true,
    },
    commitSubject: {
      type: "text",
      nullable: true,
    },
    author_date: {
      type: "timestamp",
      nullable: true,
    },
    author_offset_min: {
      type: "integer",
      nullable: true,
    },
    commit_date: {
      type: "timestamp",
      nullable: true,
    },
    commit_offset_min: {
      type: "integer",
      nullable: true,
    },
  },
  key: ["hash"],
  unscopedKey: true,
  keyEdge: {
    role: "repository",
    relationType: "code.commit-repository",
    legacyRelationTypes: ["commit"],
    side: "from",
    target: "repository",
    optional: true,
    requiredForFill: true,
  },
  relations: {
    exact: [
      {
        relation: "authoredBy",
        to: "account",
        labels: { en: ["Authored by", "Commits"], ru: ["Автор", "Коммиты"] },
      },
      {
        relation: "code.commit-repository",
        to: "repository",
        labels: {
          en: ["Commit in repository", "Has commit"],
          ru: ["Коммит в репозитории", "Содержит коммит"],
        },
      },
    ],
    out: ["authoredBy", "commit", "code.commit-repository"],
    in: ["deploysCommit", "contains"],
  },
} as const;
