import { operationReceipts } from "@madarch/contract-operation-receipt";
import { createPostgresOperationReceipts } from "@madarch/plugin-operation-receipts";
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

function storageWiring(isPg: boolean, seed: ReturnType<typeof buildSeedRows>) {
  if (!isPg) {
    return {
      plugins: [createMemoryGraphStorage(seed)],
      grants: { "graph-storage-memory": { read: [], provide: ["graph.storage"] } },
      opReads: [] as string[],
    };
  }
  return {
    plugins: [createPostgresGraphStorage(), createPostgresOperationReceipts()],
    grants: {
      "graph-storage-postgres": { read: ["storage"], provide: ["graph.storage"] },
      "operation-receipts-postgres": { read: ["storage"], provide: [operationReceipts.name] },
    },
    opReads: [operationReceipts.name],
  };
}
const receiptOpt = (
  mode: "none" | "memory" | "postgres",
  opts?: { onReceipt?: Parameters<typeof createOperations>[0]["onReceipt"] },
) => ({
  ...(mode === "postgres" ? { receiptSinkToken: operationReceipts } : {}),
  ...(opts?.onReceipt ? { onReceipt: opts.onReceipt } : {}),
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
  const sw = storageWiring(mode === "postgres", seed);
  const gOps = createGraphOperations({ resolveScope, onAccessChange });
  const evOps = createGraphOperations({ resolveScope, onAccessChange, mode: "events" });
  return {
    plugins: [...sw.plugins, createGraph(), gOps, evOps, ...entities.plugins, ...fill.plugins],
    providers: [
      { token: graphOperations, owner: "graph-operations", prefix: "graph" },
      ...entities.providers,
      ...fill.providers,
    ],
    grants: {
      ...sw.grants,
      "system.graph": { read: ["graph.storage"], provide: ["graph"] },
      "graph-operations": { read: ["graph"], provide: [graphOperations.name] },
      "events-operations": { read: ["graph", "operations.registry"], provide: [] },
      ...entities.grants,
      ...fill.grants,
    },
    opReads: [...sw.opReads, graphOperations.name, ...entities.opReads, ...fill.opReads],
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

export function buildRuntimeWiring(
  host: Host,
  graphMode: "none" | "memory" | "postgres",
  serve: boolean,
  opts?: {
    ruleHost?: Parameters<typeof createOperations>[0]["ruleHost"];
    onReceipt?: Parameters<typeof createOperations>[0]["onReceipt"];
  },
) {
  const available = new Set<string>();
  const start = buildStartWiring(host, process.env, available);
  if (serve) restoreWorkspace(host, start.workspace);
  const g = graphMode === "none" ? EMPTY_WIRING : buildGraphWiring(host, graphMode, start.workspace.contentLanguage);
  const ids = new Map(g.providers.map(({ owner }) => [owner, owner === "graph-operations" ? "graph" : owner]));
  for (const id of ids.values()) available.add(id);
  const allowRegistration = graphMode !== "none";
  const ops = createOperations({
    host,
    providers: [...g.providers, ...start.providers],
    allowRegistration,
    ...receiptOpt(graphMode, opts),
    ...(opts?.ruleHost ? { ruleHost: opts.ruleHost } : {}),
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
