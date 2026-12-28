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
    status: { type: "value-set-value", nullable: true, values: ["active", "draft"] },
    participants: { type: "text" },
    steps: { type: "text", nullable: true },
    alternativeFlows: { type: "text", nullable: true },
    postconditions: {
      type: "text",
      nullable: true,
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
      [useCasePrimaryActor.relation]: [["use-case"], useCasePrimaryActor.targets],
      "doc.use-case-system": [["use-case"], ["software-system"]],
      implements: [["feature"], ["use-case"]],
      supports: [["screen"], ["use-case"]],
    },
    out: ["primaryActor", "hasPart", "refines", "partOf", "doc.use-case-system"],
    in: ["verifies", "supports", "realises", "documents", "refines", "implements"],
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
} as const;
