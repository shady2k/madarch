import { locales, t } from "./messages.ts";
export const schema = {
  dag: "dependencies",
  prefix: "requirement",
  sources: ["iso.29148.2018"],
  catalogId: "iso29148.requirement",
  kind: "doc.requirement",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "FR",
  titleField: "statement",
  fields: {
    identifier: {
      type: "text",
    },
    statement: {
      type: "text",
    },
    type: {
      type: "text",
      nullable: true,
    },
    priority: {
      type: "value-set-value",
      nullable: true,
    },
    status: {
      type: "value-set-value",
      values: ["draft", "active", "retired"],
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          statement: "State the trigger or condition and the observable outcome or measurable threshold.",
          type: "Classify the obligation, not the test that checks it.",
        },
        avoid: ["Avoid vague goals such as “easy to use”.", "Do not replace the obligation with test steps."],
        example:
          "docToolchain EARS-6: if `createTask` or `copyTask` would overwrite an existing project file, `dtcw` must abort without changing it.",
      },
      ru: {
        hints: {
          statement: "Укажите условие и наблюдаемый результат или измеримый порог.",
          type: "Классифицируйте обязательство, а не способ его проверки.",
        },
        avoid: [
          "Не используйте расплывчатые цели вроде «должно быть удобно».",
          "Не подменяйте обязательство шагами теста.",
        ],
        example:
          "docToolchain, EARS-6: если `createTask` или `copyTask` перезапишет существующий файл проекта, `dtcw` должен прервать операцию, не изменив файл.",
      },
    },
  },
  key: ["identifier"],
  relations: {
    acyclic: ["partOf", "refines"],
    exact: [
      {
        relation: "has-statement",
        to: "statement",
        labels: { en: ["Has statement", "Statement for"], ru: ["Имеет утверждение", "Утверждение для"] },
      },
      {
        relation: "partOf",
        to: "feature",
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
    ] as const,
    out: ["refines", "satisfies", "partOf", "has-statement"],
    in: ["verifies", "affects", "satisfies", "refines", "documents", "implements"],
    legacyIds: ["implements"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "statement", format: "markdown" }],
  },
  grounding: {
    strictAutomationDraft: true,
    blocks: [{ field: "statement", kind: "field", required: true }],
    requiredRelations: [
      {
        relation: "partOf",
        targets: ["feature", "product", "software-system"],
        count: 1,
        minCount: true,
        requiredFor: ["active"],
        targetContext: {
          feature: [
            { relation: "delivers", target: "goal" },
            { relation: "hasGoal", target: "product", incoming: true },
          ],
        },
      },
    ],
  },
} as const;
