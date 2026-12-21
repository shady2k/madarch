import { automationStore } from "@madarch/contract-automation";
import { automationOperations, createAutomationOperations } from "@madarch/plugin-automation-operations";
import { createPostgresAutomationStorage } from "@madarch/plugin-automation-storage";
import { createOperations } from "@madarch/plugin-operations";
import { buildStartWiring } from "./start-flow.ts";
import { createGraph } from "@madarch/plugin-graph";
import { createGraphOperations, graphOperations, progressiveReadToolSchemas } from "@madarch/plugin-graph-operations";
import { createPostgresGraphStorage } from "@madarch/plugin-graph-storage";
import { createMemoryGraphStorage } from "@madarch/plugin-graph-memory";
import { buildEntityWiring, buildSeedRows } from "./entities.ts";
import { buildFillWiring } from "./fill.ts";
import type { Host } from "./host.ts";

function mergeEntityWiring(a: ReturnType<typeof buildEntityWiring>, b: ReturnType<typeof buildEntityWiring>) {
  const plugins = new Map([...a.plugins, ...b.plugins].map((plugin) => [plugin.manifest.id, plugin]));
  const providers = new Map([...a.providers, ...b.providers].map((provider) => [provider.owner, provider]));
  return {
    plugins: [...plugins.values()],
    providers: [...providers.values()],
    grants: { ...a.grants, ...b.grants },
    opReads: [...new Set([...a.opReads, ...b.opReads])],
  };
}
const resolveScope = (ctx: { workspaceId: string; principal: { id: string }; revision: string }) => ({
  graphId: ctx.workspaceId,
  subject: ctx.principal.id,
  revision: ctx.revision,
});

function buildGraphWiring(host: Host, mode: "memory" | "postgres", lang: (ws: string) => string | undefined) {
  const onAccessChange = (listener: () => void) => host.subscribe(listener);
  const seed = buildSeedRows(host, process.env.MADARCH_SEED);
  const legacy = buildEntityWiring(resolveScope, process.env.MADARCH_TEMPLATE, process.env.MADARCH_SEED);
  const entities = mergeEntityWiring(
    buildEntityWiring(resolveScope, "product-management"),
    buildEntityWiring(resolveScope, "dev-workspace"),
  );
  const fill = buildFillWiring(process.env, process.cwd(), progressiveReadToolSchemas(), lang);
  const isPg = mode === "postgres";
  const store = isPg ? createPostgresGraphStorage() : createMemoryGraphStorage(seed);
  const gOps = createGraphOperations({ resolveScope, onAccessChange });
  const storageGrant = isPg
    ? { "graph-storage-postgres": { read: ["storage"], provide: ["graph.storage"] } }
    : { "graph-storage-memory": { read: [], provide: ["graph.storage"] } };
  return {
    plugins: [store, createGraph(), gOps, ...entities.plugins, ...fill.plugins],
    providers: [
      { token: graphOperations, owner: "graph-operations", prefix: "graph" },
      ...entities.providers,
      ...fill.providers,
    ],
    grants: {
      ...storageGrant,
      "system.graph": { read: ["graph.storage"], provide: ["graph"] },
      "graph-operations": { read: ["graph"], provide: [graphOperations.name] },
      ...entities.grants,
      ...fill.grants,
    },
    opReads: [graphOperations.name, ...entities.opReads, ...fill.opReads],
    legacyOwners: new Set([
      "graph-operations",
      ...legacy.providers.map(({ owner }) => owner),
      ...fill.providers.map(({ owner }) => owner),
    ]),
  };
}

const EMPTY_WIRING = {
  plugins: [],
  providers: [],
  grants: {},
  opReads: [] as string[],
  legacyOwners: new Set<string>(),
};
function restoreWorkspace(host: Host, workspace: ReturnType<typeof buildStartWiring>["workspace"]): void {
  if (!host.current().workspaceId && !process.env.MADARCH_HOST_ACCESS?.trim())
    host.setWorkspace(workspace.lastWorkspaceId() ?? "");
}

function automationWiring(host: Host, enabled: boolean) {
  if (!enabled) return { plugins: [], providers: [], grants: {}, opReads: [] as string[] };
  return {
    plugins: [
      createPostgresAutomationStorage(),
      createAutomationOperations((context) => {
        const access = host.current();
        if (
          access.principal.id !== context.principal.id ||
          access.workspaceId !== context.workspaceId ||
          access.revision !== context.revision
        )
          throw new Error("Automation authority changed");
        return access.permissions;
      }),
    ],
    providers: [{ token: automationOperations, owner: "automation-operations", prefix: "automation" }],
    grants: {
      "automation-storage-postgres": { read: ["storage"], provide: [automationStore.name] },
      "automation-operations": { read: [automationStore.name], provide: [automationOperations.name] },
    },
    opReads: [automationOperations.name],
  };
}

export function buildRuntimeWiring(host: Host, graphMode: "none" | "memory" | "postgres", serve: boolean) {
  const available = new Set<string>();
  const start = buildStartWiring(host, process.env, available);
  if (serve) restoreWorkspace(host, start.workspace);
  const graph =
    graphMode === "none" ? EMPTY_WIRING : buildGraphWiring(host, graphMode, start.workspace.contentLanguage);
  const auto = automationWiring(host, graphMode === "postgres");
  const g = {
    ...graph,
    plugins: [...graph.plugins, ...auto.plugins],
    grants: { ...graph.grants, ...auto.grants },
    opReads: [...graph.opReads, ...auto.opReads],
  };
  const ids = new Map(g.providers.map(({ owner }) => [owner, owner === "graph-operations" ? "graph" : owner]));
  for (const id of ids.values()) available.add(id);
  const allowRegistration = graphMode !== "none";
  const ops = createOperations({
    host,
    providers: [...g.providers, ...start.providers, ...auto.providers],
    allowRegistration,
    providerAvailability: (workspaceId) => {
      const enabled = start.workspace.enabledPlugins(workspaceId);
      return (owner) => {
        const id = ids.get(owner);
        if (!id) return true;
        return enabled ? enabled.has(id) : !serve && g.legacyOwners.has(owner);
      };
    },
  });
  return { g, start, ops, allowRegistration };
}
