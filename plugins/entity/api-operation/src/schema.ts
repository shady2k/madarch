import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "api-operation",
  sources: ["openapi.3.1.1"],
  catalogId: "local.api-operation",
  kind: "code.operation",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "name",
  summaryField: "summary",
  fields: {
    name: { type: "text" },
    httpMethod: { type: "text", nullable: true },
    path: { type: "path", nullable: true },
    rpc: { type: "text", nullable: true },
    summary: { type: "text", nullable: true },
    public: { type: "boolean", nullable: true },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          name: "Use a stable operation identifier such as createOrder or Orders.GetOrder; on create pass ownerId pointing to its contract.",
          httpMethod: "Record the HTTP verb (GET, POST, PUT, DELETE) for HTTP operations; leave empty for RPC.",
          summary: "State what the operation does and its key outcome or side effect in one sentence.",
          public: "Mark true only for operations exposed outside the system boundary.",
        },
        avoid: [
          "Do not duplicate the entire API specification here — keep shared versioning in the parent contract.",
          "Do not mix transport verbs into the operation name when httpMethod or path already captures them.",
          "Do not model internal service helper functions as api-operation entries.",
        ],
        example:
          "Good: ownerId: <contract ID>, createOrder — POST /v1/orders, creates an order and returns 201 (public: true). Bad: Orders API — belongs in contract, or omitting ownerId.",
      },
      ru: {
        hints: {
          name: "Задайте стабильный идентификатор операции, например createOrder или Orders.GetOrder; при создании передайте ownerId контракта.",
          httpMethod: "Укажите HTTP-метод (GET, POST, PUT, DELETE) для REST-операций; для RPC оставьте пустым.",
          summary: "В одном предложении опишите действие операции и её основной результат или побочный эффект.",
          public: "Ставьте true только для операций, доступных за пределами системы.",
        },
        avoid: [
          "Не дублируйте здесь весь API целиком — общие метаданные и версия живут в родительском contract.",
          "Не смешивайте HTTP-метод с именем, если он уже задан в httpMethod и path.",
          "Не заводите api-operation на внутренние вспомогательные функции кода.",
        ],
        example:
          "Хорошо: ownerId: <ID контракта>, createOrder — POST /v1/orders, создаёт заказ и возвращает 201 (public: true). Плохо: Orders API — это contract, или без ownerId.",
      },
    },
  },
  key: ["name"],
  keyEdge: {
    role: "code.operation-contract",
    relationType: "code.operation-contract",
    side: "from",
    target: "contract",
  },
  relations: {
    out: ["partOf", "hasInput", "hasOutput", "providesApi", "code.operation-contract"],
    in: ["verifies", "implements", "documents", "contains"],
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
      "code.operation-contract": [["api-operation"], ["contract"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
  grounding: {
    blocks: [
      { field: "summary", kind: "field" },
    ],
  },
} as const;
