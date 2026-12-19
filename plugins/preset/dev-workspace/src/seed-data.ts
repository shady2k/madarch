export type SeedRelationType = "implements" | "blocks" | "decides" | "describes" | "depends_on";

export interface WorkspaceEntity {
  readonly id: string;
  readonly entityType: "task" | "adr" | "diagram" | "component";
  readonly title: string;
  readonly summary?: string;
  readonly tags: readonly string[];
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
  readonly [key: string]: unknown;
}

export interface WorkspaceEdge {
  readonly id: string;
  readonly relationType: SeedRelationType;
  readonly fromId: string;
  readonly toId: string;
  readonly note: string;
  readonly active: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly updatedBy: string;
}

interface ComponentRow {
  readonly id: string;
  readonly title: string;
  readonly kind: string;
  readonly desc: string;
  readonly contracts: readonly string[];
  readonly tags: readonly string[];
}

const COMPONENT_ROWS: readonly ComponentRow[] = [
  {
    id: "cmp-kernel",
    title: "Microkernel",
    kind: "kernel",
    desc: "Minimal domain-neutral plugin host managing lifecycle, grants, health, and tracing.",
    contracts: ["plugin-api"],
    tags: ["kernel-v2", "core"],
  },
  {
    id: "cmp-plugin-api",
    title: "Plugin API SDK",
    kind: "contract",
    desc: "Public contract types for plugins, tokens, effects, migrations, and lifecycle signals.",
    contracts: ["plugin-api"],
    tags: ["kernel-v2", "contract"],
  },
  {
    id: "cmp-operations",
    title: "Operations Registry",
    kind: "plugin",
    desc: "Neutral registry exposing list, describe, and invoke with one visibility predicate.",
    contracts: ["operations.v1"],
    tags: ["kernel-v2", "operations"],
  },
  {
    id: "cmp-graph",
    title: "Graph Engine",
    kind: "plugin",
    desc: "Driver-neutral graph engine behind graph.v1 with provenance history and replay safety.",
    contracts: ["graph.v1"],
    tags: ["kernel-v2", "graph"],
  },
  {
    id: "cmp-entity-task",
    title: "Task Entity Plugin",
    kind: "plugin",
    desc: "Standalone task tracker plugin registered as system.entity.task over graph.v1 and operations.v1.",
    contracts: ["entity.task.v1", "operations.v1", "graph.v1"],
    tags: ["dogfooding", "entity-plugin"],
  },
  {
    id: "cmp-entity-adr",
    title: "ADR Entity Plugin",
    kind: "plugin",
    desc: "Standalone architecture decision plugin registered as system.entity.adr.",
    contracts: ["entity.adr.v1", "operations.v1", "graph.v1"],
    tags: ["dogfooding", "entity-plugin"],
  },
  {
    id: "cmp-entity-diagram",
    title: "Diagram Entity Plugin",
    kind: "plugin",
    desc: "Standalone Mermaid and text diagram plugin registered as system.entity.diagram.",
    contracts: ["entity.diagram.v1", "operations.v1", "graph.v1"],
    tags: ["dogfooding", "entity-plugin"],
  },
  {
    id: "cmp-entity-component",
    title: "Component Entity Plugin",
    kind: "plugin",
    desc: "Standalone system component registry plugin registered as system.entity.component.",
    contracts: ["entity.component.v1", "operations.v1", "graph.v1"],
    tags: ["dogfooding", "entity-plugin"],
  },
  {
    id: "cmp-dev-workspace",
    title: "Dev Workspace Preset",
    kind: "plugin",
    desc: "Lightweight preset connecting the four entity plugins and providing starter kernel-v2 seed data.",
    contracts: ["dev.workspace.v1", "operations.v1", "graph.v1"],
    tags: ["dogfooding", "preset"],
  },
  {
    id: "cmp-mcp",
    title: "MCP Adapter Plugin",
    kind: "plugin",
    desc: "Thin JSON-RPC 2.0 MCP adapter delegating strictly to operations.v1.",
    contracts: ["mcp.v1", "operations.v1"],
    tags: ["dogfooding", "mcp"],
  },
];

const EDGE_ROWS: readonly [SeedRelationType, string, string, string][] = [
  ["decides", "adr-0001", "cmp-kernel", "Sets graphId isolation boundary"],
  ["decides", "adr-0002", "cmp-operations", "Mandates single operations surface"],
  ["decides", "adr-0003", "cmp-graph", "Defines explicit write outcomes"],
  ["decides", "adr-0004", "cmp-entity-task", "Splits entities into independent plugins"],
  ["describes", "dgm-kernel-v2-architecture", "cmp-kernel", "High-level plugin map"],
  ["describes", "dgm-kernel-v2-architecture", "cmp-dev-workspace", "Shows preset and entity plugins"],
  ["describes", "dgm-mcp-operation-flow", "cmp-mcp", "Illustrates MCP delegation"],
  ["depends_on", "cmp-entity-task", "cmp-graph", "Stores tasks and links via graph.v1"],
  ["depends_on", "cmp-entity-adr", "cmp-graph", "Stores ADRs and links via graph.v1"],
  ["depends_on", "cmp-entity-diagram", "cmp-graph", "Stores diagrams and links via graph.v1"],
  ["depends_on", "cmp-entity-component", "cmp-graph", "Stores components and links via graph.v1"],
  ["depends_on", "cmp-mcp", "cmp-operations", "Delegates all tool calls"],
  ["depends_on", "cmp-operations", "cmp-plugin-api", "Uses ServiceToken and Plugin types"],
  ["implements", "tsk-entity-plugins", "cmp-entity-task", "Delivers standalone entity plugins"],
  ["implements", "tsk-entity-plugins", "adr-0004", "Enforces zero cross-plugin imports"],
  ["implements", "tsk-mcp-adapter", "cmp-mcp", "Delivers thin MCP plugin"],
  ["implements", "tsk-mcp-adapter", "adr-0002", "Reuses operations.v1 predicate"],
  ["implements", "tsk-web-stand", "cmp-dev-workspace", "Serves seeded records on :7823"],
  ["blocks", "tsk-entity-plugins", "tsk-web-stand", "Provides entity plugins and preset"],
  ["blocks", "tsk-mcp-adapter", "tsk-web-stand", "Provides agent MCP surface"],
];

export function seedComponents(actor: string, ts: string): WorkspaceEntity[] {
  return COMPONENT_ROWS.map((r) => ({
    id: r.id,
    title: r.title,
    tags: r.tags,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    updatedBy: actor,
    entityType: "component" as const,
    componentKind: r.kind,
    status: "active",
    description: r.desc,
    contracts: r.contracts,
  }));
}

export function seedEdges(actor: string, ts: string): WorkspaceEdge[] {
  return EDGE_ROWS.map(([relationType, fromId, toId, note]) => ({
    id: `${relationType}:${fromId}:${toId}`,
    relationType,
    fromId,
    toId,
    note,
    active: true,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    updatedBy: actor,
  }));
}
