import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "research",
  sources: [internalEntityCatalogSource],
  catalogId: "local.research",
  kind: "doc.research",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "RES",
  summaryField: "question",
  titleField: "title",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      values: ["planned", "in-progress", "completed", "superseded"],
    },
    question: {
      type: "text",
    },
    scope: {
      type: "text",
      nullable: true,
    },
    method: {
      type: "text",
      nullable: true,
    },
    findings: {
      type: "text",
      nullable: true,
    },
    sources: {
      type: "text-list",
      nullable: true,
    },
    researchedAt: {
      type: "timestamp",
      nullable: true,
    },
  },
  key: ["identifier"],
  statusSnapshot: {
    statusField: "status",
    requireOn: ["completed", "superseded"],
    requiredFields: ["findings", "sources", "researchedAt"],
    immutableIn: ["completed", "superseded"],
    allowTransitions: {
      completed: ["superseded"],
    },
  },
  relations: {
    out: ["investigates", "supersedes", "identifies", "partOf"],
    in: ["supersedes", "informs", "describes", "documents"],
    endpoints: {
      investigates: [["research"], ["idea", "hypothesis", "open-question"]],
      supersedes: [["research"], ["research"]],
      informs: [["adr"], ["research"]],
      identifies: [["research"], ["risk", "technical-debt"]],
      partOf: [["research"], ["product", "software-system"]],
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
