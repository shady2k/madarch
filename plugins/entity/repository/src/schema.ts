import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  sources: ["opentelemetry.vcs-attributes"],
  prefix: "repository",
  catalogId: "local.vcs-repository",
  kind: "code.repository",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "url",
  titleField: "name",
  listColumns: ["name", "url", "default_branch", "tree_snapshot"],
  fields: {
    name: {
      type: "text",
    },
    url: {
      type: "git-remote",
      nullable: true,
    },
    default_branch: {
      type: "text",
      nullable: true,
    },
    tree_snapshot: {
      type: "text",
      nullable: true,
    },
    history_shallow: {
      type: "boolean",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    exact: [
      {
        relation: "code.contains",
        to: "directory",
        labels: { en: ["Contains", "Contained in"], ru: ["Содержит", "Содержится в"] },
      },
      {
        relation: "code.contains",
        to: "file",
        labels: { en: ["Contains", "Contained in"], ru: ["Содержит", "Содержится в"] },
      },
    ],
    out: ["code.contains"],
    in: [
      "product.uses-repository",
      "code.file-repository",
      "code.module-repository",
      "code.directory-repository",
      "code.database-repository",
      "code.contract-repository",
      "code.ci-workflow-repository",
      "code.commit-repository",
      "ops.release-repository",
      "pr-repository",
      "commit",
    ],
    keyOnly: [
      "code.file-repository",
      "code.module-repository",
      "code.directory-repository",
      "code.database-repository",
      "code.contract-repository",
      "code.ci-workflow-repository",
      "code.commit-repository",
      "ops.release-repository",
      "pr-repository",
    ],
    endpoints: {
      "code.module-repository": [["module"], ["repository"]],
      "code.contract-repository": [["contract"], ["repository"]],
      "code.ci-workflow-repository": [["ci-workflow"], ["repository"]],
      "ops.release-repository": [["release"], ["repository"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
