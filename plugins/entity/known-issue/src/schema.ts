import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "known-issue",
  catalogId: "local.known-issue",
  kind: "doc.known-issue",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "symptom",
  fields: {
    name: {
      type: "text",
    },
    symptom: {
      type: "text",
      nullable: true,
    },
    fix: {
      type: "text",
      nullable: true,
    },
    issueCommand: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: ["refines", "documents"],
    in: ["refines", "documents"],
  },
} as const;
