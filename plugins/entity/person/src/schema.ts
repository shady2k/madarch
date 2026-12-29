import { locales, t } from "./messages.ts";
export const schema = {
  dag: "root",
  prefix: "person",
  sources: ["backstage.catalog.membership"],
  catalogId: "org.person",
  kind: "org.person",
  title: t("title"),
  locales,
  menu: t("menu"),
  summaryField: "responsibility",
  titleField: "name",
  fields: {
    uid: {
      type: "text",
      technical: true,
    },
    name: {
      type: "text",
    },
    role: {
      type: "text",
      nullable: true,
    },
    handle: {
      type: "text",
      nullable: true,
    },
    email: {
      type: "text",
      nullable: true,
    },
    contacts: {
      type: "text-list",
      nullable: true,
    },
    responsibility: {
      type: "text",
      nullable: true,
    },
    identity: {
      type: "text",
      nullable: true,
    },
  },
  key: ["uid"],
  relations: {
    out: ["owns", "authored", "executes", "assigns", "approves", "holds", "memberOf", "decides"],
    in: [
      "owned-by",
      "ownedBy",
      "authoredBy",
      "executedBy",
      "assignedTo",
      "approvedBy",
      "assigns",
      "authored",
      "decides",
      "work-executor",
      "belongsTo",
      "maintainedBy",
    ],
    endpoints: {
      "owned-by": [["open-question"], ["person"]],
      belongsTo: [["account"], ["person"]],
      maintainedBy: [["account"], ["person"]],
      authoredBy: [["deployment", "document"], ["person"]],
    },
    endpointValues: {
      belongsTo: { from: { kind: ["user"] } },
      maintainedBy: { from: { kind: ["bot", "service"] } },
    },
  },
  presentation: {
    version: "1.0.0",
    acceptsBlocks: true,
    bodyFields: [{ field: "responsibility", format: "markdown" }],
  },
  grounding: {
    blocks: [
      { field: "responsibility", kind: "field" },
    ],
  },
} as const;
