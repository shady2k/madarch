import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  sources: ["c4.abstractions"],
  prefix: "service",
  catalogId: "c4.container",
  kind: "code.service",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "purpose",
  titleField: "name",
  fields: {
    name: {
      type: "text",
    },
    path: {
      type: "path",
      nullable: true,
    },
    language: {
      type: "text",
      nullable: true,
    },
    frameworks: {
      type: "text-list",
      nullable: true,
    },
    runtime: {
      type: "text",
      nullable: true,
    },
    purpose: {
      type: "text",
      nullable: true,
    },
  },
  key: ["name"],
  relations: {
    out: [
      "contains",
      "providesApi",
      "consumesApi",
      "publishes",
      "subscribes",
      "dependsOn",
      "ownedBy",
      "code.service.contains",
      "container.contains-component",
    ],
    in: ["verifies", "partOf", "code.service.contains"],
    keyOnly: ["container.contains-component"],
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
      "container.contains-component": [["service"], ["component"]],
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "purpose", format: "markdown" }],
  },
} as const;
