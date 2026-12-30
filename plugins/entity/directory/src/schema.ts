import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: ["spdx.3.0.1.model"],
  prefix: "directory",
  catalogId: "local.directory",
  kind: "code.directory",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "path",
  fields: {
    path: {
      type: "path",
    },
  },
  key: ["path"],
  keyEdge: {
    role: "code.directory-repository",
    relationType: "code.directory-repository",
    side: "from",
    target: "repository",
  },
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
      {
        relation: "code.directory-repository",
        to: "repository",
        labels: {
          en: ["Directory in repository", "Has directory"],
          ru: ["Каталог в репозитории", "Содержит каталог"],
        },
      },
    ],
    out: ["code.contains", "code.directory-repository"],
    in: ["code.contains", "code.module-folder"],
    endpoints: {
      "code.module-folder": [["module"], ["directory"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
