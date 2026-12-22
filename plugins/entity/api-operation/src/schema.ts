import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "api-operation",
  catalogId: "local.api-operation",
  kind: "code.operation",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "op-",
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
  relations: {
    out: ["partOf", "hasInput", "hasOutput", "providesApi"],
    in: ["implements", "documents", "contains"],
  },
} as const;
