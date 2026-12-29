import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "incident",
  sources: ["google.sre.postmortem"],
  catalogId: "sre.incident",
  kind: "ops.incident",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "INC",
  titleField: "name",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    started_at: {
      type: "timestamp",
      nullable: true,
    },
    detected_at: {
      type: "timestamp",
      nullable: true,
    },
    acknowledged_at: {
      type: "timestamp",
      nullable: true,
    },
    mitigated_at: {
      type: "timestamp",
      nullable: true,
    },
    resolved_at: {
      type: "timestamp",
      nullable: true,
    },
    severity: {
      type: "text",
      nullable: true,
    },
    summary: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["affects", "hasPart"],
    in: ["affects"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
} as const;
