import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  prefix: "deployment",
  sources: ["dora.delivery-metrics"],
  catalogId: "local.deployment",
  kind: "ops.deployment",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "checkResult",
  titleField: "releaseVersion",
  fields: {
    releaseVersion: {
      type: "text",
    },
    commitSha: {
      type: "text",
      nullable: true,
    },
    deployedAt: {
      type: "timestamp",
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
    checkResult: {
      type: "text",
      nullable: true,
    },
    authorId: {
      type: "text",
      nullable: true,
    },
  },
  key: ["releaseVersion", "deployedAt"],
  keyEdge: {
    role: "ops.deployment-environment",
    relationType: "deployedTo",
    side: "from",
    target: "environment",
  },
  relations: {
    out: ["deployedTo", "authoredBy", "executedBy", "ownedBy", "partOf", "contains", "deploysRelease", "deploysCommit"],
    endpoints: {
      deploysRelease: [["deployment"], ["release"]],
      deploysCommit: [["deployment"], ["commit"]],
      authoredBy: [["deployment"], ["person"]],
    },
    in: ["authored", "owns", "executes", "partOf", "contains", "describes", "documents"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
