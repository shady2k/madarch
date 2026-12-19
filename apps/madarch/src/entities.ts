import { createEntityAdr, entityAdr } from "@madarch/plugin-adr";
import { createEntityComponent, entityComponent } from "@madarch/plugin-component";
import {
  DEV_WORKSPACE_PRESET,
  buildSeedDataset,
  createDevWorkspace,
  devWorkspace,
} from "@madarch/plugin-dev-workspace";
import { createEntityDiagram, entityDiagram } from "@madarch/plugin-diagram";
import { createEntityTask, entityTask } from "@madarch/plugin-task";
import type { Host } from "./host.ts";
import type { MemoryGraphSeed } from "./memory-graph.ts";

interface ScopeInput {
  readonly workspaceId: string;
  readonly principal: { readonly id: string };
  readonly revision: string;
}

const ENTITY_PERMS = new Set<string>(DEV_WORKSPACE_PRESET.permissions);
const SEED_EPOCH = "1970-01-01T00:00:00.000Z";
const DISABLED_SEED = new Set(["none", "false", "0"]);

export function buildSeedRows(host: Host, seedEnv?: string): MemoryGraphSeed | undefined {
  const access = host.current();
  const mode = seedEnv?.trim().toLowerCase() ?? "";
  if (!access.workspaceId || DISABLED_SEED.has(mode)) return undefined;
  const shouldSeed = mode === "dev-workspace" || access.permissions.some((perm) => ENTITY_PERMS.has(perm));
  if (!shouldSeed) return undefined;
  const dataset = buildSeedDataset(access.principal.id || "system");
  const items = [
    ...dataset.entities.map((value) => ({
      id: `node:${value.id}`,
      fact: { kind: "node", value },
      validFrom: SEED_EPOCH,
    })),
    ...dataset.edges.map((value) => ({
      id: `edge:${value.id}`,
      fact: { kind: "edge", value },
      validFrom: SEED_EPOCH,
    })),
  ];
  return { graphId: access.workspaceId, items };
}

export function buildEntityWiring(
  resolveScope: (ctx: ScopeInput) => { graphId: string; subject: string; revision: string },
) {
  const opts = { resolveScope, pageSize: 200, now: () => new Date().toISOString() };
  const providers = [
    { token: entityTask, owner: "task", prefix: "task" },
    { token: entityAdr, owner: "adr", prefix: "adr" },
    { token: entityDiagram, owner: "diagram", prefix: "diagram" },
    { token: entityComponent, owner: "component", prefix: "component" },
    { token: devWorkspace, owner: "dev-workspace", prefix: "dev" },
  ];
  return {
    plugins: [
      createEntityTask(opts),
      createEntityAdr(opts),
      createEntityDiagram(opts),
      createEntityComponent(opts),
      createDevWorkspace(opts),
    ],
    providers,
    grants: DEV_WORKSPACE_PRESET.grants,
    opReads: providers.map(({ token }) => token.name),
  };
}
