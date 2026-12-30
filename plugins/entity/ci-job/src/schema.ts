import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "ci-job",
  sources: ["otel.cicd-attributes"],
  catalogId: "otel.cicd-task",
  kind: "code.ci-job",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "working_directory",
  fields: {
    name: {
      type: "text",
    },
    working_directory: {
      type: "path",
      nullable: true,
    },
    steps: {
      type: "text-list",
      nullable: true,
    },
    uses: {
      type: "text-list",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "code.ci-job-workflow",
    relationType: "code.ci-job-workflow",
    side: "from",
    target: "ci-workflow",
  },
  relations: {
    out: ["partOf", "code.ci-job-workflow"],
    in: ["hasPart"],
    endpoints: {
      "code.ci-job-workflow": [["ci-job"], ["ci-workflow"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [
      { field: "steps", format: "plain" },
      { field: "uses", format: "plain" },
    ],
  },
  grounding: {
    blocks: [
      { field: "steps", kind: "text-list" },
      { field: "uses", kind: "text-list" },
    ],
  },
} as const;
