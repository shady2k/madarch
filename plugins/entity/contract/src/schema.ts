import { locales, t } from "./messages.ts";

export const schema = {
  dag: "dependencies",
  prefix: "contract",
  sources: ["openapi.3.1.1", "asyncapi.3.0.0"],
  catalogId: "local.interface-contract",
  kind: "code.contract",
  title: t("title"),
  locales,
  menu: t("menu"),
  titleField: "title",
  summaryField: "format",
  fields: {
    path: { type: "path", sourceFile: "single" },
    title: { type: "text" },
    format: { type: "text", nullable: true },
    specVersion: { type: "text", nullable: true },
    apiVersion: { type: "text", nullable: true },
  },
  authoringGuide: {
    fallback: "en",
    locales: {
      en: {
        hints: {
          path: "Use the canonical spec path inside the repository (e.g. api/openapi.yaml); on create pass ownerId pointing to its repository.",
          title: "Name the whole interface contract, not a single endpoint.",
          format: "Specify the contract format such as OpenAPI, AsyncAPI, gRPC, or GraphQL.",
          apiVersion: "Record the published contract version, distinct from specVersion.",
        },
        avoid: [
          "Do not create a contract for a single endpoint — model that as an api-operation linked to the contract.",
          "Do not list internal helper types or ad-hoc payloads as interface contracts.",
          "Do not confuse specVersion (e.g. OpenAPI 3.1.1) with apiVersion (e.g. 2.4.0).",
        ],
        example:
          "Good: ownerId: <repository ID>, Orders HTTP API (OpenAPI 3.1.1, apiVersion 2.4.0, api/orders.yaml). Bad: GET /orders (belongs in api-operation), or omitting ownerId.",
      },
      ru: {
        hints: {
          path: "Укажите канонический путь к спецификации в репозитории (например, api/openapi.yaml); при создании передайте ownerId репозитория.",
          title: "Назовите весь контракт интерфейса целиком, а не отдельный эндпоинт.",
          format: "Укажите формат контракта: OpenAPI, AsyncAPI, gRPC или GraphQL.",
          apiVersion: "Запишите версию самого API отдельно от версии стандарта specVersion.",
        },
        avoid: [
          "Не заводите contract на один эндпоинт — для этого есть api-operation, связанная с контрактом.",
          "Не описывайте внутренние вспомогательные типы и разовые структуры как внешний контракт.",
          "Не путайте specVersion (OpenAPI 3.1.1) с apiVersion (2.4.0).",
        ],
        example:
          "Хорошо: ownerId: <ID репозитория>, Orders HTTP API (OpenAPI 3.1.1, apiVersion 2.4.0, api/orders.yaml). Плохо: GET /orders (это api-operation), или без ownerId.",
      },
    },
  },
  key: ["path"],
  keyEdge: {
    role: "code.contract-repository",
    relationType: "code.contract-repository",
    side: "from",
    target: "repository",
  },
  relations: {
    out: ["contains", "hasDocumentation", "partOf", "code.contract-repository"],
    in: ["verifies", "documents", "partOf", "providesApi", "consumesApi", "code.operation-contract"],
    keyOnly: ["code.operation-contract"],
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
      "code.contract-repository": [["contract"], ["repository"]],
      "code.operation-contract": [["api-operation"], ["contract"]],
    },
  },
} as const;
