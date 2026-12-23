import { locales, t } from "./messages.ts";
export const schema = {
  prefix: "use-case",
  catalogId: "local.use-case",
  kind: "doc.use-case",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "uc-",
  summaryField: "goal",
  titleField: "name",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    goal: {
      type: "text",
      nullable: true,
    },
    preconditions: {
      type: "text",
      nullable: true,
    },
    participants: { type: "text", nullable: true },
    steps: { type: "text", nullable: true },
    postconditions: {
      type: "text",
      nullable: true,
    },
  },
  key: ["identifier"],
  relations: {
    out: ["hasPart", "realises", "refines", "partOf"],
    in: ["documents", "refines"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
