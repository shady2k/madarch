import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  prefix: "state-machine",
  sources: ["omg.uml.2.5.1.state-machines"],
  catalogId: "uml.state-machine",
  kind: "uml.state-machine",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "description",
  fields: {
    name: {
      type: "text",
    },
    lifecycle_of: {
      type: "text",
      nullable: true,
    },
    description: {
      type: "text",
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name the lifecycle model after the entity whose states it governs (e.g. Order Lifecycle).",
          lifecycle_of: "Identify the exact domain object or field whose status values this machine controls.",
          description: "Summarize the valid start state, terminal states, and key transition invariants.",
        },
        avoid: [
          "Do not document a single user flow or step list here — use use-case or runtime-scenario.",
          "Do not create a state-machine for a static enum that has no transition rules.",
          "Do not skip terminal states or illegal transitions that matter to callers.",
        ],
        example:
          "Good: Order Lifecycle (lifecycle_of: order.status) — draft → paid → shipped → delivered; cancelled allowed only before shipped. Bad: Checkout clicks.",
      },
      ru: {
        hints: {
          name: "Назовите модель по сущности, чьими состояниями она управляет (например, Жизненный цикл заказа).",
          lifecycle_of: "Укажите конкретный объект или поле, чьи статусы подчиняются этой машине.",
          description: "Кратко опишите начальное и конечные состояния и ключевые инварианты переходов.",
        },
        avoid: [
          "Не описывайте здесь пользовательский сценарий по шагам — для этого есть use-case или runtime-scenario.",
          "Не создавайте state-machine для простого перечисления без правил переходов.",
          "Не пропускайте терминальные состояния и критичные запреты переходов.",
        ],
        example:
          "Хорошо: Жизненный цикл заказа (lifecycle_of: order.status) — draft → paid → shipped → delivered; отмена только до shipped. Плохо: шаги оплаты.",
      },
    },
  },
  key: ["name"],
  relations: {
    out: ["hasPart", "defines"],
    in: ["defines", "partOf", "constrains", "state-belongs-to-machine", "transition-machine"],
    keyOnly: ["state-belongs-to-machine", "transition-machine"],
    endpoints: {
      "state-belongs-to-machine": [["state"], ["state-machine"]],
      "transition-machine": [["transition"], ["state-machine"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "description", format: "markdown" }],
  },
  grounding: {
    blocks: [
      { field: "description", kind: "field" },
    ],
  },
} as const;
