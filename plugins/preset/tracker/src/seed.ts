import {
  seedCoreEntities,
  seedEdges,
  type SeedRelations,
  type WorkspaceEdge,
  type WorkspaceEntity,
} from "./seed-data.ts";

export interface SeedDataset {
  readonly entities: readonly WorkspaceEntity[];
  readonly edges: readonly WorkspaceEdge[];
}

function seedTasks(): WorkspaceEntity[] {
  return [
    {
      id: "tsk-wire-tracker",
      entityType: "task",
      title: "Replace legacy preset with tracker",
      causeId: "def-missing-preset",
      status: "in_progress",
      priority: "high",
      assignee: "developer",
      summary: "Register the tracker preset with product, milestone, task, defect, and person plugins.",
    },
    {
      id: "tsk-verify-tracker",
      entityType: "task",
      title: "Verify tracker preset grounding and lifecycle",
      causeId: "def-missing-preset",
      status: "todo",
      priority: "medium",
      assignee: "developer",
      summary: "Check grounding plugins, permissions, and idempotent seeding for tracker.",
    },
  ];
}

export function buildSeedDataset(relations: SeedRelations): SeedDataset {
  return {
    entities: [...seedCoreEntities(), ...seedTasks()],
    edges: seedEdges(relations),
  };
}
