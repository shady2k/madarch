import { seedComponents, seedEdges, type WorkspaceEdge, type WorkspaceEntity } from "./seed-data.ts";

export interface SeedDataset {
  readonly entities: readonly WorkspaceEntity[];
  readonly edges: readonly WorkspaceEdge[];
}

const DEFAULT_ACTOR = "seed:kernel-v2";
const DEFAULT_TIMESTAMP = "2026-12-19T19:00:00.000Z";

const ARCH_DIAGRAM = `flowchart LR
  Host["apps/madarch"] --> Kernel["packages/kernel"]
  Kernel --> Ops["operations.v1"]
  Cli["plugins/interface/cli"] --> Ops
  Mcp["plugins/interface/mcp"] --> Ops
  Web["plugins/interface/web"] --> Ops
  Task["plugins/entity/task"] --> Ops
  Adr["plugins/entity/adr"] --> Ops
  Diagram["plugins/entity/diagram"] --> Ops
  Comp["plugins/entity/component"] --> Ops
  Preset["plugins/preset/dev-workspace"] --> Ops
  Task --> Graph["graph.v1"]
  Adr --> Graph
  Diagram --> Graph
  Comp --> Graph
  Preset --> Graph
  Engine["plugins/data/graph"] --> Graph`;

const FLOW_DIAGRAM = `sequenceDiagram
  participant Agent
  participant Mcp as plugins/interface/mcp
  participant Ops as operations.v1
  participant Entity as plugins/entity/task
  participant Graph as graph.v1
  Agent->>Mcp: tools/call task.create
  Mcp->>Ops: invoke(name, args, signal)
  Ops->>Ops: check visibility and parse schema
  Ops->>Entity: handler(parsed, context)
  Entity->>Graph: apply(scope, requestId, changes, signal)
  Graph-->>Entity: ApplyOutcome
  Entity-->>Ops: settled result
  Ops->>Ops: re-check access
  Ops-->>Mcp: result
  Mcp-->>Agent: MCP tool response`;

function baseMeta(id: string, title: string, tags: readonly string[], actor: string, ts: string) {
  return { id, title, tags, version: 1, createdAt: ts, updatedAt: ts, updatedBy: actor };
}

type AdrTuple = readonly [string, string, string, string, string, string];

const ADR_ROWS: readonly AdrTuple[] = [
  [
    "adr-0001",
    "Universal graph platform isolated by graphId",
    "architecture",
    "The platform serves knowledge bases, tracking, and software design without core domain coupling.",
    "Isolate scopes strictly by graphId; place software-development schemas in entity plugins.",
    "Core contracts stay domain-neutral and reusable across unrelated workspaces.",
  ],
  [
    "adr-0002",
    "Single visibility predicate via operations.v1",
    "security",
    "CLI, MCP, and web surfaces must enforce identical authorization, validation, and revocation rules.",
    "Expose registered actions solely through operations.v1 list, describe, and invoke.",
    "Adapters stay thin and cannot bypass access checks or reach storage directly.",
  ],
  [
    "adr-0003",
    "Driver-neutral graph with explicit apply outcomes",
    "graph",
    "Lost commit confirmations must never be confused with rollbacks or silently dropped.",
    "Return explicit committed, rolled_back, or unknown outcomes from graph.v1 apply.",
    "Callers handle ambiguous writes safely without tying graph rules to one storage engine.",
  ],
  [
    "adr-0004",
    "Independent entity plugins over public contracts",
    "modularity",
    "Workspaces should toggle task, ADR, diagram, and component models independently.",
    "Split entity models into standalone plugins with no cross-plugin imports; keep dev-workspace as preset.",
    "Disabling one entity plugin removes only its operations while preserving graph nodes and links.",
  ],
];

function seedAdrs(actor: string, ts: string): WorkspaceEntity[] {
  return ADR_ROWS.map(([id, title, tag, context, decision, consequences]) => ({
    ...baseMeta(id, title, ["adr", tag], actor, ts),
    entityType: "adr",
    status: "accepted",
    date: "2026-12-19",
    context,
    decision,
    consequences,
  }));
}

function seedDiagrams(actor: string, ts: string): WorkspaceEntity[] {
  return [
    {
      ...baseMeta("dgm-kernel-v2-architecture", "kernel-v2 Plugin Architecture", ["diagram", "mermaid"], actor, ts),
      entityType: "diagram",
      format: "mermaid",
      description: "Layered boundary map connecting host, microkernel, operations.v1, entity plugins, and graph.v1.",
      content: ARCH_DIAGRAM,
    },
    {
      ...baseMeta("dgm-mcp-operation-flow", "MCP to Graph Operation Flow", ["diagram", "mermaid"], actor, ts),
      entityType: "diagram",
      format: "mermaid",
      description: "End-to-end call flow from an agent through plugins/interface/mcp and operations.v1 into graph.v1.",
      content: FLOW_DIAGRAM,
    },
  ];
}

function seedTasks(actor: string, ts: string): WorkspaceEntity[] {
  return [
    {
      ...baseMeta("tsk-entity-plugins", "Split dev-workspace into entity plugins", ["task", "dogfooding"], actor, ts),
      entityType: "task",
      status: "in_review",
      priority: "high",
      assignee: "dev-l1",
      summary: "Provide standalone task, adr, diagram, and component entity plugins plus preset.",
    },
    {
      ...baseMeta("tsk-mcp-adapter", "Implement thin plugins/interface/mcp adapter", ["task", "mcp"], actor, ts),
      entityType: "task",
      status: "in_review",
      priority: "high",
      assignee: "dev-l1",
      summary: "Expose operations.v1 list, describe, and invoke over standard MCP JSON-RPC 2.0.",
    },
    {
      ...baseMeta("tsk-web-stand", "Enable dogfooding workspace on stand :7823", ["task", "stand"], actor, ts),
      entityType: "task",
      status: "in_progress",
      priority: "high",
      assignee: "teamlead",
      summary: "Wire entity plugins, dev-workspace preset, mcp, and web on work/kernel-v2-stand for live inspection.",
    },
  ];
}

export function buildSeedDataset(actor = DEFAULT_ACTOR, timestamp = DEFAULT_TIMESTAMP): SeedDataset {
  return {
    entities: [
      ...seedComponents(actor, timestamp),
      ...seedAdrs(actor, timestamp),
      ...seedDiagrams(actor, timestamp),
      ...seedTasks(actor, timestamp),
    ],
    edges: seedEdges(actor, timestamp),
  };
}
