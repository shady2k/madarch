import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "technical-debt",
  sources: ["arc42.risks-and-debt"],
  catalogId: "local.technical-debt",
  kind: "doc.technical-debt",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "DEBT",
  titleField: "title",
  summaryField: "summary",
  fields: {
    identifier: {
      type: "text",
    },
    title: {
      type: "text",
    },
    summary: {
      type: "text",
      nullable: true,
    },
    severity: {
      type: "value-set-value",
      nullable: true,
    },
    remediation: {
      type: "text",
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
          title: "Name the concrete architectural or code shortcut and where it lives.",
          summary: "Explain why it exists today and the ongoing maintenance or delivery cost it causes.",
          remediation: "Describe the target end state and how to pay it down safely in increments.",
        },
        avoid: [
          "Do not file a user-visible bug here — use defect for broken behavior.",
          "Do not record a one-off implementation chore — use task for ready-to-execute work.",
          "Do not log generic complaints like 'clean up code' without naming the cost and target state.",
        ],
        example:
          "Good: Sync SQL export blocks API worker on >10k rows; remediation: stream via cursor with chunked HTTP response. Bad: Refactor backend.",
      },
      ru: {
        hints: {
          title: "Назовите конкретный компромисс в коде или архитектуре и место в системе.",
          summary: "Объясните, почему он появился и какую постоянную цену команда платит за него.",
          remediation: "Опишите целевое состояние и безопасный план постепенного погашения.",
        },
        avoid: [
          "Не заводите сюда баг с нарушением ожидаемого поведения — это defect.",
          "Не подменяйте долгом обычную разовую задачу на разработку — для этого есть task.",
          "Не пишите общие жалобы вроде «причесать код» без описания цены и целевого решения.",
        ],
        example:
          "Хорошо: Синхронная выгрузка SQL блокирует воркер на >10k строк; план: перевести на курсор и потоковый ответ. Плохо: Рефакторинг бэкенда.",
      },
    },
  },
  key: ["identifier"],
  relations: {
    acyclic: ["partOf"],
    out: ["affects", "partOf", "dependsOn", "refines"],
    in: ["implements", "documents", "refines", "identifies"],
    endpoints: {
      identifies: [["research"], ["risk", "technical-debt"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "remediation", format: "markdown" },
    ],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
      { field: "remediation", kind: "field" },
    ],
  },
} as const;
