import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  sources: [internalEntityCatalogSource],
  prefix: "rule",
  catalogId: "local.rule",
  kind: "arch.rule",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "RULE",
  summaryField: "rationale",
  titleField: "title",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
      nullable: true,
    },
    statement: {
      type: "text",
    },
    rationale: {
      type: "text",
    },
    status: {
      type: "value-set-value",
      values: ["active", "retired", "needs-review"],
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          title: "Provide a short title separately from the full rule statement.",
          statement: "State what is allowed or forbidden, under what condition, and in which scope.",
          rationale: "Explain why the constraint exists, separately from how it is enforced.",
        },
        avoid: [
          "Do not specify UI behaviour or error wording as a domain rule.",
          "Do not write a prohibition without its condition.",
        ],
        example: "My Meetings (MeetingCannotBeChangedAfterStartRule): a meeting cannot be changed once it has started.",
      },
      ru: {
        hints: {
          title: "Укажите короткое название отдельно от полной формулировки правила.",
          statement: "Укажите, что допустимо или запрещено, при каком условии и где действует правило.",
          rationale: "Объясните причину ограничения отдельно от способа его проверки.",
        },
        avoid: [
          "Не выдавайте поведение интерфейса или текст ошибки за правило предметной области.",
          "Не пишите запрет без условия его применения.",
        ],
        example: "My Meetings (MeetingCannotBeChangedAfterStartRule): после начала встречи её нельзя изменить.",
      },
    },
  },
  key: ["identifier"],
  relations: {
    exact: [
      {
        relation: "has-statement",
        to: "statement",
        labels: { en: ["Has statement", "Statement for"], ru: ["Имеет утверждение", "Утверждение для"] },
      },
      {
        relation: "partOf",
        to: "milestone",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
      {
        relation: "based-on",
        to: "adr",
        labels: { en: ["Based on", "Incoming: Based on"], ru: ["Основано на", "Входящая: Основано на"] },
      },
      {
        relation: "enforced-by",
        to: "file",
        labels: {
          en: ["Enforced by", "Enforces rule"],
          ru: ["Обеспечивается", "Обеспечивает правило"],
        },
      },
      {
        relation: "enforced-by",
        to: "symbol",
        labels: {
          en: ["Enforced by", "Enforces rule"],
          ru: ["Обеспечивается", "Обеспечивает правило"],
        },
      },
    ],
    out: ["based-on", "enforced-by", "partOf", "appliesTo", "has-statement"],
    in: ["verifies", "decides", "describes", "documents", "rule-check-rule"],
    keyOnly: ["rule-check-rule"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "statement", format: "markdown" },
      { field: "rationale", format: "markdown" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    supportsNeedsReview: true,
    blocks: [
      { field: "statement", kind: "field", required: true },
      { field: "rationale", kind: "field", required: true },
    ],
  },
} as const;
