export type SeedRelationKey = "milestone_product" | "affects" | "blocks" | "owns" | "executes";
export type SeedRelations = Readonly<Record<SeedRelationKey, string>>;

export interface WorkspaceEntity {
  readonly id: string;
  readonly entityType: "product" | "milestone" | "task" | "defect" | "person";
  readonly title: string;
  readonly [key: string]: unknown;
}

export interface WorkspaceEdge {
  readonly relationKey: SeedRelationKey;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly note: string;
}

const PRODUCT_ROWS: readonly WorkspaceEntity[] = [
  {
    id: "prod-madarch",
    entityType: "product",
    title: "madarch",
    identifier: "PROD-MADARCH",
    name: "madarch",
    status: "active",
    summary: "Universal knowledge graph and issue tracker platform.",
  },
];

const MILESTONE_ROWS: readonly WorkspaceEntity[] = [
  {
    id: "ms-tracker-v1",
    entityType: "milestone",
    title: "Tracker v1",
    identifier: "MS-TRACKER-1",
    name: "Tracker v1",
    status: "active",
    criterion: "Core product, milestone, task, defect, and person flows work end to end.",
  },
];

const PERSON_ROWS: readonly WorkspaceEntity[] = [
  {
    id: "per-owner",
    entityType: "person",
    title: "Project Owner",
    uid: "owner",
    name: "Project Owner",
    role: "owner",
    responsibility: "Sets priorities and accepts milestones.",
  },
  {
    id: "per-dev",
    entityType: "person",
    title: "Developer",
    uid: "developer",
    name: "Developer",
    role: "engineer",
    responsibility: "Implements tasks and resolves defects.",
  },
];

const DEFECT_ROWS: readonly WorkspaceEntity[] = [
  {
    id: "def-missing-preset",
    entityType: "defect",
    title: "Missing tracker preset in template list",
    identifier: "DEF-1",
    name: "Missing tracker preset in template list",
    severity: "high",
    status: "open",
    steps: "Open workspace settings and inspect the available templates.",
    expected: "Product management and Tracker templates are listed.",
    actual: "Legacy dev-workspace template is shown instead of Tracker.",
  },
];

const EDGE_ROWS: readonly [SeedRelationKey, string, string, string][] = [
  ["milestone_product", "ms-tracker-v1", "prod-madarch", "Targets the madarch product"],
  ["affects", "def-missing-preset", "prod-madarch", "Affects template selection"],
  ["owns", "per-owner", "prod-madarch", "Owns the product"],
  ["executes", "per-dev", "tsk-wire-tracker", "Implements the tracker preset"],
  ["blocks", "tsk-wire-tracker", "tsk-verify-tracker", "Preset must exist before verification"],
];

export function seedCoreEntities(): WorkspaceEntity[] {
  return [...PRODUCT_ROWS, ...MILESTONE_ROWS, ...PERSON_ROWS, ...DEFECT_ROWS];
}

export function seedEdges(relations: SeedRelations): WorkspaceEdge[] {
  return EDGE_ROWS.map(([relationKey, fromId, toId, note]) => ({
    relationKey,
    relationType: relations[relationKey],
    fromId,
    toId,
    note,
  }));
}
