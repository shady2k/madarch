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
    path: { type: "path" },
    title: { type: "text" },
    format: { type: "text", nullable: true },
    specVersion: { type: "text", nullable: true },
    apiVersion: { type: "text", nullable: true },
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
      "code.contract-repository": [["contract"], ["repository"]],
      "code.operation-contract": [["api-operation"], ["contract"]],
    },
  },
} as const;
