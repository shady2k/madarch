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
    exact: [
      {
        relation: "partOf",
        to: "product",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
      {
        relation: "partOf",
        to: "software-system",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
      {
        relation: "supersedes",
        to: "research",
        labels: { en: ["Supersedes", "Superseded by"], ru: ["Заменяет", "Заменено исследованием"] },
      },
      {
        relation: "investigates",
        to: "idea",
        labels: { en: ["Investigates", "Investigated by"], ru: ["Исследует", "Исследуется в"] },
      },
      {
        relation: "investigates",
        to: "hypothesis",
        labels: { en: ["Investigates", "Investigated by"], ru: ["Исследует", "Исследуется в"] },
      },
      {
        relation: "investigates",
        to: "open-question",
        labels: { en: ["Investigates", "Investigated by"], ru: ["Исследует", "Исследуется в"] },
      },
      {
        relation: "identifies",
        to: "risk",
        labels: { en: ["Identifies", "Identified by"], ru: ["Выявляет", "Выявлено в"] },
      },
      {
        relation: "identifies",
        to: "technical-debt",
        labels: { en: ["Identifies", "Identified by"], ru: ["Выявляет", "Выявлено в"] },
      },
    ],
    out: ["investigates", "supersedes", "identifies", "partOf"],
    in: ["supersedes", "informs", "describes", "documents"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
