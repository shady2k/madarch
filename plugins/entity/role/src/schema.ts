import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "role",
  sources: ["w3c.org.2014"],
  catalogId: "local.role",
  kind: "org.role",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "summary",
  fields: {
    name: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    scope: {
      type: "value-set-value",
      values: ["organization", "product", "system", "team"],
      nullable: true,
    },
    responsibilities: {
      type: "text-list",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["draft", "active", "needs-review"],
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name a role, not its current holder.",
          scope: "Say where the role has authority.",
          responsibilities: "Say what the role owns and what it may change.",
        },
        avoid: ["Do not name an individual.", "Do not define a role by a single permission."],
        example: "My Meetings: a Host manages a meeting and may edit its details or attendee list.",
      },
      ru: {
        hints: {
          name: "Назовите роль, а не того, кто сейчас её выполняет.",
          scope: "Укажите, где действуют полномочия роли.",
          responsibilities: "Укажите, за что роль отвечает и что вправе менять.",
        },
        avoid: ["Не указывайте конкретного человека.", "Не сводите роль к одному разрешению."],
        example: "My Meetings: ведущий (Host) отвечает за встречу и может менять её сведения и список участников.",
      },
    },
  },
  key: ["name"],
  relations: {
    acyclic: ["partOf"],
    required: { partOf: { target: ["product", "software-system", "organization", "team"], count: 1 } },
    exact: [
      {
        relation: "partOf",
        to: "organization",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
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
        relation: "partOf",
        to: "team",
        labels: { en: ["Part of", "Contains part"], ru: ["Является частью", "Содержит часть"] },
      },
    ] as const,
    out: ["partOf", "relatesTo", "has-statement"],
    in: ["primaryActor", "holds", "assignedTo", "documents", "relatesTo"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "responsibilities", format: "plain" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    supportsNeedsReview: true,
    blocks: [
      { field: "summary", kind: "field" },
      { field: "responsibilities", kind: "text-list" },
    ],
  },
} as const;
