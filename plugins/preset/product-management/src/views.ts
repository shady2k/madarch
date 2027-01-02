import { catalogAreas } from "./catalog.ts";
import { presentation } from "./messages.ts";
import { evidencePanel, glossary, relations } from "./profiles.ts";
import { automations } from "@madarch/contract-automation";
import { roles } from "./roles.ts";

const repository = { operation: "repository.list", titleField: "name" };
const glossaryOperation = glossary.operations.list;
const taskOperation = "task.list";
const taskViews = [
  { key: "default", labelKey: "navigation-task-list", settings: { display: "table" } },
  { key: "board", labelKey: "navigation-task-board", settings: { display: "board", groupBy: "status" } },
] as const;
const collections = {
  [taskOperation]: { navigation: { views: taskViews } },
  [glossaryOperation]: {
    navigation: { searchGroup: { key: "glossary", labelKey: "glossary" } },
  },
};
const list = (operation: string) => ({ kind: "list", operation }) as const;
const sections = [
  {
    key: "arch",
    labelKey: "architecture",
    items: ["component.list", "diagram.list", "service.list", "state-machine.list", "runtime-scenario.list"].map(list),
  },
  { key: "domains", labelKey: "domains", items: [list("use-case.list")] },
  { key: "decisions", labelKey: "decisions", items: [list("adr.list")] },
  {
    key: "questions",
    labelKey: "questions",
    items: [{ ...list("open-question.list"), input: { where: { status: "open" } } }],
  },
  {
    key: "work",
    labelKey: "work",
    items: [
      { kind: "link", operation: "task.list", labelKey: "tasks" },
      { kind: "link", operation: "task.list", labelKey: "board", query: { view: "board" } },
      { ...list("milestone.list"), input: { where: { status: "active" }, limit: 1 }, fallbackInput: { limit: 1 } },
    ],
  },
  { key: "files", labelKey: "files", items: [{ ...list("file.list"), input: { limit: 5 } }] },
] as const;

const navigation = {
  pages: ["home", "catalog", "sources", "automations", "events", "settings"],
  views: catalogAreas.flatMap(({ sections }) =>
    Object.values(sections).flatMap((ops): { operation: string; view: string }[] =>
      ops.flatMap((operation) =>
        operation === taskOperation
          ? taskViews.map(({ key }) => ({ operation, view: key }))
          : [{ operation, view: "default" }],
      ),
    ),
  ),
};

export const views = {
  navigation,
  collections,
  roles,
  roleSource: { operation: "template.state" },
  catalog: { areas: catalogAreas, presentation, collections },
  glossaryOperation,
  automations,
  automationsPage: { nav: { anyOperation: [automations.operations.rule.list] } },
  evidencePanel,
  relations,
  home: {
    evidencePanel,
    template: { operation: "template.state", titleField: "title" },
    workspace: { operation: "workspace.current", select: "workspace", titleField: "name" },
    revision: {
      ...repository,
      input: { limit: 1 },
      snapshotField: "tree_snapshot",
      snapshotLength: 7,
      branchField: "default_branch",
    },
    events: { operation: "events.list", input: { limit: 1 }, displayLimit: 20 },
    evidence: {
      operation: evidencePanel.operations.page,
      input: { page: "home", includeRelations: false },
      section: evidencePanel.section,
      sectionField: evidencePanel.fields.section,
      textField: evidencePanel.fields.text,
      sections: { architecture: "architecture", kernel: "architecture", storage: "storage" },
    },
    projection: {
      titleFields: ["title", "name", "path"],
      summaryFields: ["summary", "description", "purpose", "goal", "context"],
      dateField: "updatedAt",
    },
    displayLimit: 5,
    sections,
  },
  sources: {
    sections: [{ ...repository, referenceFields: ["default_branch", "tree_snapshot"], labelKey: "repositories" }],
  },
} as const;
