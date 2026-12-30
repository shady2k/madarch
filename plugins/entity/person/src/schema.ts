import { locales, t } from "./messages.ts";

const OWNS_TARGETS = [
  "product",
  "goal",
  "feature",
  "host",
  "environment",
  "deployment",
  "document",
  "component",
  "service",
  "software-system",
] as const;

const AUTHORED_TARGETS = ["document", "person", "deployment", "adr", "component"] as const;
const EXECUTES_TARGETS = ["deployment", "task"] as const;
const APPROVES_TARGETS = ["adr", "pull-request", "deployment", "requirement", "feature"] as const;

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
    exact: [
      {
        relation: "memberOf",
        to: "organization",
        labels: { en: ["Member of", "Has member"], ru: ["Состоит в", "Включает участника"] },
      },
      {
        relation: "memberOf",
        to: "team",
        labels: { en: ["Member of", "Has member"], ru: ["Состоит в", "Включает участника"] },
      },
      {
        relation: "holds",
        to: "role",
        labels: { en: ["Holds", "Held by"], ru: ["Занимает роль", "Занята участником"] },
      },
      {
        relation: "assigns",
        to: "person",
        labels: { en: ["Assigns", "Assigned by"], ru: ["Назначает", "Назначен участником"] },
      },
      ...OWNS_TARGETS.map(
        (to) =>
          ({
            relation: "owns",
            to,
            labels: { en: ["Owns", "Owned by"], ru: ["Владеет", "В собственности"] },
          }) as const,
      ),
      ...AUTHORED_TARGETS.map(
        (to) =>
          ({
            relation: "authored",
            to,
            labels: { en: ["Authored", "Authored by"], ru: ["Автор", "Создано участником"] },
          }) as const,
      ),
      ...EXECUTES_TARGETS.map(
        (to) =>
          ({
            relation: "executes",
            to,
            labels: { en: ["Executes", "Executed by"], ru: ["Выполняет", "Выполняется участником"] },
          }) as const,
      ),
      ...APPROVES_TARGETS.map(
        (to) =>
          ({
            relation: "approves",
            to,
            labels: { en: ["Approves", "Approved by"], ru: ["Утверждает", "Утверждено участником"] },
          }) as const,
      ),
    ],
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
    blocks: [{ field: "responsibility", kind: "field" }],
  },
} as const;
