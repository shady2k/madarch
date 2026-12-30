import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "release",
  sources: ["dora.delivery-metrics"],
  catalogId: "local.release",
  kind: "ops.release",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "notes",
  fields: {
    name: {
      type: "text",
    },
    notes: {
      type: "text",
      nullable: true,
    },
    released_at: {
      type: "timestamp",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      nullable: true,
    },
  },
  key: ["name"],
  keyEdge: {
    role: "repository",
    relationType: "ops.release-repository",
    side: "from",
    target: "repository",
    optional: true,
    requiredForFill: true,
  },
  relations: {
    out: ["contains", "hasDistributionArtifact", "ops.release-repository"],
    in: ["deploysRelease", "contains"],
    endpoints: {
      deploysRelease: [["deployment"], ["release"]],
      "ops.release-repository": [["release"], ["repository"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "notes", format: "markdown" }],
  },
  grounding: {
    blocks: [
      { field: "notes", kind: "field" },
    ],
  },
} as const;
