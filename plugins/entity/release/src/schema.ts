import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "release",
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
  relations: {
    out: ["contains", "hasDistributionArtifact"],
    in: ["contains"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "notes", format: "markdown" }],
  },
} as const;
