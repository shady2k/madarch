export type SeedRelationKey = "milestone_product" | "affects" | "blocks" | "owns" | "executes";
export type SeedRelations = Readonly<Record<SeedRelationKey, string>>;

interface EntityMeta {
  readonly id: string;
  readonly title: string;
}

export interface ProductSeedEntity extends EntityMeta {
  readonly entityType: "product";
  readonly identifier: string;
  readonly name: string;
  readonly status: "active";
  readonly summary: string;
}

export interface MilestoneSeedEntity extends EntityMeta {
  readonly entityType: "milestone";
  readonly identifier: string;
  readonly name: string;
  readonly status: "active";
  readonly criterion: string;
}

export interface PersonSeedEntity extends EntityMeta {
  readonly entityType: "person";
  readonly uid: string;
  readonly name: string;
  readonly role: string;
  readonly responsibility: string;
}

export interface DefectSeedEntity extends EntityMeta {
  readonly entityType: "defect";
  readonly identifier: string;
  readonly name: string;
  readonly severity: string;
  readonly status: "open";
  readonly steps: string;
  readonly expected: string;
  readonly actual: string;
}

export interface TaskSeedEntity extends EntityMeta {
  readonly entityType: "task";
  readonly causeId: string;
  readonly status: "todo" | "in_progress";
  readonly priority: "high" | "medium";
  readonly assignee: string;
  readonly summary: string;
}

export type WorkspaceEntity =
  | ProductSeedEntity
  | MilestoneSeedEntity
  | PersonSeedEntity
  | DefectSeedEntity
  | TaskSeedEntity;

export interface WorkspaceEdge {
  readonly relationKey: SeedRelationKey;
  readonly relationType: string;
  readonly fromId: string;
  readonly toId: string;
  readonly note: string;
}

const PRODUCT_ROWS: readonly ProductSeedEntity[] = [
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

const MILESTONE_ROWS: readonly MilestoneSeedEntity[] = [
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

const PERSON_ROWS: readonly PersonSeedEntity[] = [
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

const DEFECT_ROWS: readonly DefectSeedEntity[] = [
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
