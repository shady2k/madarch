import { internalEntityCatalogSource } from "@madarch/entity-runtime";
import { locales, t } from "./messages.ts";

export const schema = {
  dag: "root",
  sources: [internalEntityCatalogSource],
  prefix: "account",
  catalogId: "org.account",
  kind: "org.account",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "email",
  titleField: "name",
  fields: {
    uid: {
      type: "text",
      technical: true,
    },
    name: {
      type: "text",
    },
    kind: {
      type: "value-set-value",
      values: ["user", "bot", "service"],
    },
    email: {
      type: "text",
      nullable: true,
    },
    handle: {
      type: "text",
      nullable: true,
    },
    source: {
      type: "text",
      nullable: true,
    },
  },
  key: ["uid"],
  relations: {
    exact: [
      {
        relation: "belongsTo",
        to: "person",
        labels: { en: ["Belongs to", "Account"], ru: ["Принадлежит", "Учётная запись"] },
      },
      {
        relation: "maintainedBy",
        to: "person",
        labels: { en: ["Maintained by", "Maintains"], ru: ["Поддерживается", "Поддерживает"] },
      },
    ],
    out: ["belongsTo", "maintainedBy"],
    in: ["authoredBy"],
    endpoints: {
      authoredBy: [["commit"], ["account"]],
    },
    endpointValues: {
      belongsTo: { from: { kind: ["user"] } },
      maintainedBy: { from: { kind: ["bot", "service"] } },
    },
  },
  presentation: { version: "1.0.0", acceptsBlocks: true },
} as const;
