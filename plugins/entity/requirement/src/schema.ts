import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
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
          "docToolchain EARS-6: if createTask or copyTask would overwrite an existing project file, dtcw must abort without changing it.",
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
          "docToolchain, EARS-6: если createTask или copyTask перезапишет существующий файл проекта, dtcw должен прервать операцию, не изменив файл.",
      },
    },
  },
  key: ["identifier"],
  relations: {
    out: ["refines", "verifies", "satisfies", "partOf"],
    in: ["verifies", "affects", "satisfies", "refines", "documents", "implements"],
    endpoints: {
      verifies: [
        ["acceptance-criterion", "requirement", "test-case"],
        [
          "requirement",
          "use-case",
          "rule",
          "statement",
          "adr",
          "task",
          "milestone",
          "component",
          "contract",
          "api-operation",
          "service",
          "module",
          "user-story",
          "hypothesis",
        ],
      ],
      affects: [["open-question"], ["milestone", "requirement", "adr", "component", "task"]],
      implements: [["task", "feature"], ["requirement"]],
      partOf: [["requirement"], ["feature"]],
    },
    legacyIds: ["implements"],
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
