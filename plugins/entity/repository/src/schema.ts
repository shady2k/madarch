import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "repository",
  catalogId: "local.vcs-repository",
  kind: "code.repository",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "repo-",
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
    out: ["contains", "code.contains"],
    in: [
      "contains",
      "product.uses-repository",
      "code.file-repository",
      "code.directory-repository",
      "code.database-repository",
      "code.contract-repository",
      "commit",
    ],
    keyOnly: [
      "code.file-repository",
      "code.directory-repository",
      "code.database-repository",
      "code.contract-repository",
    ],
    endpoints: {
      "code.contains": [
        ["repository", "directory"],
        ["directory", "file", "gitlink"],
      ],
      "code.contract-repository": [["contract"], ["repository"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
