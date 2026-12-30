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
    exact: [
      {
        relation: "authoredBy",
        to: "person",
        labels: { en: ["Authored by", "Author of"], ru: ["Автор", "Автор для"] },
      },
      {
        relation: "deployedTo",
        to: "environment",
        labels: { en: ["Deployed to", "Has deployment"], ru: ["Развёрнуто в", "Имеет развёртывание"] },
      },
      {
        relation: "deploysRelease",
        to: "release",
        labels: {
          en: ["Deploys release", "Release deployed by"],
          ru: ["Развёртывает выпуск", "Развёртывание выпуска"],
        },
      },
      {
        relation: "deploysCommit",
        to: "commit",
        labels: { en: ["Deploys commit", "Commit deployed by"], ru: ["Развёртывает коммит", "Развёртывание коммита"] },
      },
    ],
    out: ["deployedTo", "authoredBy", "executedBy", "ownedBy", "partOf", "contains", "deploysRelease", "deploysCommit"],
    in: ["authored", "owns", "executes", "partOf", "contains", "describes", "documents"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
