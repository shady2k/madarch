import { locales, t } from "./messages.ts";
// Activation and fill use the same selection. The system edge still scopes the key.
export const useCaseParticipantTargets = ["role", "persona", "software-system"] as const;

export const useCasePrimaryActor = {
  relation: "primaryActor",
  targets: ["role", "persona"],
  count: 1,
  requiredFor: ["active", "fill"],
} as const;

export const schema = {
  dag: "dependencies",
  prefix: "use-case",
  sources: ["omg.uml.2.5.1"],
  catalogId: "local.use-case",
  kind: "doc.use-case",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "UC",
  summaryField: "goal",
  titleField: "name",
  fields: {
    identifier: {
      type: "text",
    },
    name: {
      type: "text",
    },
    goal: {
      type: "text",
    },
    preconditions: {
      type: "text",
      nullable: true,
    },
    status: { type: "value-set-value", nullable: true, values: ["active", "draft", "needs-review"] },
    participants: { type: "text" },
    steps: { type: "text", nullable: true },
    alternativeFlows: { type: "text", nullable: true },
    postconditions: {
      type: "text",
      nullable: true,
    },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Name an action the primary actor takes.",
          goal: "State an observable or measurable result for that actor.",
          participants:
            "Name roles that interact with the system. Keep the actor distinct from the system under study.",
          "steps[].label": "Write subject + verb for each step. Describe only what an actor can observe.",
          alternativeFlows: "Reference the stable step ID (not its position) and state the outcome of the branch.",
        },
        avoid: [
          "Do not list repositories or files as participants, or make the system under study the primary actor.",
          "Do not name internal packages or components in step labels.",
          "Do not write vague goals such as ‘improve the process’ or alternatives without an outcome.",
        ],
        example:
          "Download a receipt — the customer gets a PDF for a paid order. Steps: request — Customer requests the receipt; deliver — System provides the PDF. Alternative at request: payment pending → no PDF is issued.",
      },
      ru: {
        hints: {
          name: "Назовите действие основного актора.",
          goal: "Укажите наблюдаемый или измеримый результат для этого актора.",
          participants: "Назовите роли, взаимодействующие с системой. Не смешивайте актора с рассматриваемой системой.",
          "steps[].label":
            "Пишите «субъект + глагол» для каждого шага. Описывайте только то, что может наблюдать актор.",
          alternativeFlows: "Сошлитесь на стабильный ID шага, а не на его номер, и укажите исход ветки.",
        },
        avoid: [
          "Не записывайте репозитории и файлы в участники; рассматриваемая система не может быть основным актором.",
          "Не называйте внутренние пакеты и компоненты в шагах.",
          "Не пишите расплывчатые цели вроде «улучшить процесс» или ветки без исхода.",
        ],
        example:
          "Скачать чек — покупатель получает PDF по оплаченному заказу. Шаги: request — Покупатель запрашивает чек; deliver — Система выдаёт PDF. Ветка на request: оплата не прошла → PDF не выдаётся.",
      },
    },
  },
  key: ["identifier"],
  legacyUnscopedId: true,
  idempotentCreate: true,
  keyEdge: {
    role: "doc.use-case-system",
    relationType: "doc.use-case-system",
    side: "from",
    target: "software-system",
  },
  relations: {
    exact: [
      {
        relation: "primaryActor",
        to: "persona",
        labels: { en: ["Has primary actor", "Primary actor for"], ru: ["Основной актёр", "Основной актёр для"] },
      },
      {
        relation: "primaryActor",
        to: "role",
        labels: { en: ["Has primary actor", "Primary actor for"], ru: ["Основной актёр", "Основной актёр для"] },
      },
      ...useCasePrimaryActor.targets.map(
        (target) =>
          ({
            relation: useCasePrimaryActor.relation,
            to: target,
            labels: { en: ["Has primary actor", "Primary actor for"], ru: ["Основной актёр", "Основной актёр для"] },
          }) as const,
      ),
      {
        relation: "forPersona",
        to: "persona",
        labels: { en: ["For persona", "Used by"], ru: ["Для персоны", "Используется в"] },
      },
      {
        relation: "doc.use-case-system",
        to: "software-system",
        labels: {
          en: ["Belongs to software system", "Has use case"],
          ru: ["Принадлежит программной системе", "Содержит сценарий использования"],
        },
      },
    ],
    out: ["primaryActor", "forPersona", "hasPart", "refines", "partOf", "doc.use-case-system", "has-statement"],
    in: ["journey-use-case", "verifies", "supports", "realises", "documents", "refines", "implements"],
    managed: ["journey-use-case"],
    legacyIds: ["implements"],
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    relationSections: { "in:realises": "implementation", "in:documents": "mentions" },
    bodyFields: [
      { field: "goal", format: "markdown" },
      { field: "preconditions", format: "markdown" },
      { field: "steps", format: "step-list", participantsField: "participants" },
      { field: "alternativeFlows", format: "markdown" },
      { field: "postconditions", format: "markdown" },
      { field: "participants", format: "label-list" },
    ],
  },
  grounding: {
    strictAutomationDraft: true,
    supportsNeedsReview: true,
    blocks: [
      { field: "goal", kind: "field", required: true },
      { field: "preconditions", kind: "field" },
      { field: "steps", kind: "step-list" },
      { field: "alternativeFlows", kind: "field" },
      { field: "postconditions", kind: "field" },
    ],
    referenceFields: ["participants", "steps"],
    requiredReferenceFields: ["participants"],
    allowedReferenceTargets: { participants: useCaseParticipantTargets },
    requiredRelations: [useCasePrimaryActor],
  },
} as const;
