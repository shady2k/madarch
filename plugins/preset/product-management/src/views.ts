import { automations, evidencePanel, glossary } from "./profiles.ts";

const repository = { operation: "repository.list", titleField: "name" };
const glossaryOperation = glossary.operations.list;
const collections = {
  [glossaryOperation]: {
    navigation: { pageId: glossary.pageId, searchGroup: { key: "glossary", labelKey: "glossary" } },
  },
};
const sections = [
  {
    key: "arch",
    labelKey: "architecture",
    items: [
      { kind: "list", operation: "component.list" },
      { kind: "list", operation: "diagram.list" },
      { kind: "list", operation: "service.list" },
    ],
  },
  { key: "domains", labelKey: "domains", items: [{ kind: "list", operation: "use-case.list" }] },
  { key: "decisions", labelKey: "decisions", items: [{ kind: "list", operation: "adr.list" }] },
  {
    key: "questions",
    labelKey: "questions",
    items: [{ kind: "list", operation: "open-question.list", input: { where: { status: "open" } } }],
  },
  {
    key: "work",
    labelKey: "work",
    items: [
      { kind: "link", operation: "task.list", labelKey: "tasks" },
      { kind: "link", operation: "task.list", labelKey: "board", query: { view: "board" } },
      {
        kind: "list",
        operation: "milestone.list",
        input: { where: { status: "active" }, limit: 1 },
        fallbackInput: { limit: 1 },
      },
    ],
  },
  { key: "files", labelKey: "files", items: [{ kind: "list", operation: "file.list", input: { limit: 5 } }] },
] as const;

export const views = {
  collections,
  glossaryOperation,
  glossary,
  glossaryPage: {
    id: glossary.pageId,
    route: { prefix: glossary.pageId },
    nav: { icon: "book-open", section: "top", anyOperation: [glossary.operations.list] },
  },
  automations,
  automationsPage: { nav: { icon: "activity", section: "bottom", anyOperation: [automations.operations.ruleList] } },
  evidencePanel,
  objectPage: { evidencePanel },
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
    sections: [
      { ...repository, referenceFields: ["default_branch", "tree_snapshot"] },
      {
        operation: "document.list",
        titleField: "title",
        referenceFields: ["path"],
        requireReference: true,
        labelKey: "documents",
        emptyKey: "no-documents",
      },
    ],
  },
} as const;
