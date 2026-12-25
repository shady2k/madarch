import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "directory",
  catalogId: "local.directory",
  kind: "code.directory",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "directory-",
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
    optional: true,
    requiredForFill: true,
  },
  relations: {
    out: ["contains", "code.directory.contains", "code.contains", "code.directory-repository"],
    in: ["partOf", "code.directory.contains", "code.contains", "code.module-folder"],
    endpoints: {
      "code.module-folder": [["module"], ["directory"]],
      "code.contains": [
        ["repository", "directory"],
        ["directory", "file", "gitlink"],
      ],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
