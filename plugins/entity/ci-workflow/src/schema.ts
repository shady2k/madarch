import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "ci-workflow",
  sources: ["otel.cicd-attributes"],
  catalogId: "otel.cicd-pipeline",
  kind: "code.ci-workflow",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "path",
  summaryField: "name",
  fields: {
    path: {
      type: "path",
      sourceFile: "single",
    },
    name: {
      type: "text",
      nullable: true,
    },
    on: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["path"],
  keyEdge: {
    role: "code.ci-workflow-repository",
    relationType: "code.ci-workflow-repository",
    side: "from",
    target: "repository",
  },
  relations: {
    exact: [
      {
        relation: "code.ci-workflow-repository",
        to: "repository",
        labels: {
          en: ["Defined in repository", "Contains CI workflow"],
          ru: ["Определён в репозитории", "Содержит процесс CI"],
        },
      },
    ],
    out: ["code.ci-workflow-repository"],
    in: ["defines", "code.ci-job-workflow"],
    keyOnly: ["code.ci-job-workflow"],
  },
} as const;
