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
      "code.operation-contract": [["api-operation"], ["contract"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: false,
    bodyFields: [{ field: "summary", format: "markdown" }],
  },
} as const;
