import { locales, t } from "./messages.ts";

const MITIGATED_BY_TARGETS = ["task", "adr", "requirement", "feature", "rule", "practice", "test-case"] as const;

export const schema = {
  dag: "root",
  prefix: "risk",
  sources: ["arc42.risks-and-debt"],
  catalogId: "local.risk",
  kind: "doc.risk",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "RISK",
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
    likelihood: {
      type: "value-set-value",
      nullable: true,
    },
    impact: {
      type: "value-set-value",
      nullable: true,
    },
    mitigation: {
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
          title: "State the uncertain event and what it threatens, not just a vague topic.",
          summary: "Describe the trigger, affected scope, and business or technical impact if it occurs.",
          likelihood: "Rate probability based on current evidence and rate impact separately.",
          mitigation: "Record concrete preventive or contingency actions and link mitigating work.",
        },
        avoid: [
          "Do not log an already broken feature here — use defect, or incident for a live production outage.",
          "Do not write known shortcuts without a future trigger — use technical-debt instead.",
          "Do not record a risk without an impact or a mitigation strategy.",
        ],
        example:
          "Good: Payment webhook bursts may exhaust DB pool (likelihood: medium, impact: high; mitigation: queue + backpressure). Bad: Database risk.",
      },
      ru: {
        hints: {
          title: "Сформулируйте вероятное событие и угрозу, а не размытую тему.",
          summary: "Опишите триггер, затронутую область и последствия для продукта или системы.",
          likelihood: "Оцените вероятность по текущим фактам отдельно от силы влияния.",
          mitigation: "Запишите конкретные меры снижения или план действий и свяжите их с задачами.",
        },
        avoid: [
          "Не заводите сюда уже сломанное поведение — используйте defect, а для сбоя в проде — incident.",
          "Не пишите осознанные компромиссы кода без внешней неопределённости — это technical-debt.",
          "Не оставляйте риск без оценки последствий и способа снижения.",
        ],
        example:
          "Хорошо: Всплеск вебхуков оплаты может исчерпать пул БД (вероятность: средняя, влияние: высокое; мера: очередь и backpressure). Плохо: Риск БД.",
      },
    },
  },
  key: ["identifier"],
  relations: {
    exact: MITIGATED_BY_TARGETS.map(
      (to) =>
        ({
          relation: "mitigatedBy",
          to,
          labels: { en: ["Mitigated by", "Mitigates"], ru: ["Снижается", "Снижает риск"] },
        }) as const,
    ),
    out: ["affects", "mitigatedBy", "refines"],
    in: ["mitigates", "documents", "refines", "identifies"],
    endpoints: {
      identifies: [["research"], ["risk", "technical-debt"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [
      { field: "summary", format: "markdown" },
      { field: "mitigation", format: "markdown" },
    ],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
      { field: "mitigation", kind: "field" },
    ],
  },
} as const;
