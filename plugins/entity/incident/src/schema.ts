import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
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
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Summarize the degraded capability and user impact (e.g. Checkout 502 spike).",
          started_at: "Record when user impact actually began (ISO timestamp), distinct from detected_at.",
          resolved_at: "Record when full service health was restored, distinct from mitigated_at.",
          summary: "State impact scope, root trigger, and key recovery milestones.",
        },
        avoid: [
          "Do not file a reproducible non-outage bug here — use defect.",
          "Do not log a hypothetical future outage — use risk.",
          "Do not confuse mitigation (impact stopped) with resolution (root cause fixed).",
        ],
        example:
          "Good: Checkout 502s for 18 min (EU) after expired TLS cert; started_at 2026-12-29T10:12:00Z, mitigated_at 2026-12-29T10:30:00Z by renewal. Bad: Payments bug.",
      },
      ru: {
        hints: {
          name: "Кратко назовите деградацию и влияние на пользователей (например, Всплеск 502 на оплате).",
          started_at: "Укажите время фактического начала сбоя (ISO), отдельно от detected_at.",
          resolved_at: "Укажите время полного восстановления, отдельно от mitigated_at.",
          summary: "Опишите масштаб влияния, непосредственную причину и ключевые шаги восстановления.",
        },
        avoid: [
          "Не заводите сюда обычный воспроизводимый баг без сбоя сервиса — это defect.",
          "Не записывайте гипотетический будущий сбой — для этого есть risk.",
          "Не путайте mitigated_at (влияние снято) с resolved_at (причина устранена).",
        ],
        example:
          "Хорошо: 502 на оплате 18 мин (EU) из-за истёкшего TLS; started_at 2026-12-29T10:12:00Z, mitigated_at 2026-12-29T10:30:00Z после продления. Плохо: Баг платежей.",
      },
    },
  },
  key: ["name"],
  relations: {
    exact: [
      ...(["release", "service", "environment", "host", "product", "software-system", "component"] as const).map(
        (to) =>
          ({
            relation: "affects",
            to,
            labels: { en: ["Affects", "Affected by"], ru: ["Затрагивает", "Затронут в"] },
          }) as const,
      ),
      ...(["defect", "incident"] as const).map(
        (to) =>
          ({
            relation: "hasPart",
            to,
            labels: { en: ["Contains part", "Part of"], ru: ["Содержит часть", "Является частью"] },
          }) as const,
      ),
    ],
    out: ["has-statement", "affects", "hasPart"],
    in: ["affects"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  grounding: {
    blocks: [{ field: "summary", kind: "field" }],
  },
} as const;
