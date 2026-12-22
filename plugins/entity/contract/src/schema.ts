import { locales, t } from "./messages.ts";

export const schema = {
  prefix: "contract",
  catalogId: "local.interface-contract",
  kind: "code.contract",
  title: t("title"),
  locales,
  menu: t("menu"),
  idPrefix: "ctr-",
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
  relations: {
    out: ["contains", "hasDocumentation", "partOf"],
    in: ["documents", "partOf", "providesApi", "consumesApi"],
  },
} as const;
