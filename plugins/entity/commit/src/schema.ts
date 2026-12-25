import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "commit",
  catalogId: "local.commit",
  kind: "code.commit",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "commit-",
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
  relations: {
    out: ["contains", "authoredBy", "commit"],
    in: ["partOf"],
    endpoints: {
      authoredBy: [["commit"], ["account"]],
    },
  },
} as const;
