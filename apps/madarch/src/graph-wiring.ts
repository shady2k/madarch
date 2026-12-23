import { PRODUCT_MANAGEMENT_PRESET } from "@madarch/plugin-product-management";
import type { RuleAuthority } from "@madarch/contract-operations";
import { translation } from "@madarch/plugin-translation";
import { operationReceipts } from "@madarch/contract-operation-receipt";
import { createPostgresOperationReceipts } from "@madarch/plugin-operation-receipts";
import { automationWiring, resolveAutomationHost } from "./automation.ts";
import { createContractValidator } from "@madarch/plugin-contract-validator";
import { createOperations } from "@madarch/plugin-operations";
import { buildStartWiring } from "./start-flow.ts";
import { createGraph } from "@madarch/plugin-graph";
import { createGraphOperations, graphOperations, progressiveReadToolSchemas } from "@madarch/plugin-graph-operations";
import { createPostgresGraphStorage } from "@madarch/plugin-graph-storage";
import { createMemoryGraphStorage } from "@madarch/plugin-graph-memory";
import { allowsEntityRelation, buildEntityWiring } from "./entities.ts";
import { OPTIONAL_UI_SLOTS } from "./web-plugins.ts";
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

function storageWiring(isPg: boolean) {
  if (!isPg) {
    return {
      plugins: [createMemoryGraphStorage()],
      grants: { "graph-storage-memory": { read: [], provide: ["graph.storage"] } },
      opReads: [] as string[],
    };
  }
  return {
    plugins: [createPostgresGraphStorage(true), createPostgresOperationReceipts()],
    grants: {
      "graph-storage-postgres": { read: ["storage", "queue"], provide: ["graph.storage"] },
      "operation-receipts-postgres": { read: ["eventLog"], provide: [operationReceipts.name] },
    },
    opReads: [operationReceipts.name],
  };
}
const receiptOpt = (
  mode: "none" | "memory" | "postgres",
  onReceipt?: Parameters<typeof createOperations>[0]["onReceipt"],
) => ({
  ...(mode === "postgres" ? { receiptSinkToken: operationReceipts } : {}),
  ...(onReceipt ? { onReceipt } : {}),
});
function buildGraphWiring(host: Host, mode: "memory" | "postgres", lang: (ws: string) => string | undefined) {
  const onAccessChange = (listener: () => void) => host.subscribe(listener);
  const legacy = buildEntityWiring(resolveScope, process.env.MADARCH_TEMPLATE, process.env.MADARCH_SEED);
  const entities = mergeEntityWiring(
    buildEntityWiring(resolveScope, "product-management"),
    buildEntityWiring(resolveScope, "dev-workspace"),
  );
  const fill = buildFillWiring(process.env, process.cwd(), progressiveReadToolSchemas(), lang);
  const sw = storageWiring(mode === "postgres");
  const baseOps = { resolveScope, onAccessChange };
  const owners = fillPrefixes(entities.providers);
  const gOps = createGraphOperations(baseOps);
  const evOps = createGraphOperations({ ...baseOps, mode: "events", translation, ownerPrefixes: owners });
  return {
    plugins: [...sw.plugins, createGraph(allowsEntityRelation), gOps, evOps, ...entities.plugins, ...fill.plugins],
    providers: [
      { token: graphOperations, owner: "graph-operations", prefix: "graph" },
      ...entities.providers,
      ...fill.providers,
    ],
    grants: {
      ...sw.grants,
      "system.graph": { read: ["graph.storage"], provide: ["graph"] },
      "graph-operations": { read: ["graph"], provide: [graphOperations.name] },
      "events-operations": { read: ["graph", "operations.registry", translation.name], provide: [] },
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
export function restoreWorkspace(host: Host, workspace: ReturnType<typeof buildStartWiring>["workspace"]): void {
  if (!host.current().workspaceId && !process.env.MADARCH_HOST_ACCESS?.trim())
    host.setWorkspace(workspace.lastWorkspaceId() ?? "");
}

function mergeAutomation(
  graph: ReturnType<typeof buildGraphWiring> | typeof EMPTY_WIRING,
  auto: ReturnType<typeof automationWiring>,
) {
  return {
    ...graph,
    plugins: [...graph.plugins, ...auto.plugins],
    grants: { ...graph.grants, ...auto.grants },
    opReads: [...graph.opReads, ...auto.opReads],
  };
}
function operationsProvided(registration: boolean, scoped: boolean) {
  return ["operations", ...(registration ? ["operations.registry"] : []), ...(scoped ? ["operations.scoped"] : [])];
}

function availability(
  ids: ReadonlyMap<string, string>,
  enabled: ReadonlySet<string> | undefined,
  serve: boolean,
  legacy: ReadonlySet<string>,
) {
  return (owner: string) => {
    const id = ids.get(owner);
    if (!id) return true;
    return enabled ? enabled.has(id) : !serve && legacy.has(owner);
  };
}
const fillPrefixes = (providers: readonly { prefix: string }[]) =>
  providers.flatMap(({ prefix }) => (["graph", "dev", "template"].includes(prefix) ? [] : [prefix]));
const resolveRuleHost = (host: Host, pg: boolean, override?: (binding: RuleAuthority) => Host | undefined) =>
  override ?? (pg ? (binding: RuleAuthority) => resolveAutomationHost(host, binding) : undefined);
type WiringOptions = {
  worker?: boolean;
  ruleHost?: (binding: RuleAuthority) => Host | undefined;
  startup?: Parameters<typeof createOperations>[0]["startup"];
  onReceipt?: Parameters<typeof createOperations>[0]["onReceipt"];
  builtinCatalog?: Parameters<typeof buildStartWiring>[3];
  initializeWorkspace?: () => Promise<void>;
};
export function buildRuntimeWiring(
  host: Host,
  graphMode: "none" | "memory" | "postgres",
  serve: boolean,
  options: WiringOptions = {},
) {
  const { worker = serve, ruleHost: override, onReceipt, startup, builtinCatalog } = options;
  const available = new Set<string>();
  const start = buildStartWiring(host, process.env, available, builtinCatalog, options.initializeWorkspace);
  const graph =
    graphMode === "none" ? EMPTY_WIRING : buildGraphWiring(host, graphMode, start.workspace.contentLanguage);
  const isPg = graphMode === "postgres";
  const presets = [PRODUCT_MANAGEMENT_PRESET];
  const workflows = (id: string) =>
    presets.find(({ id: key }) => key === start.workspace.template(id))?.workflows ?? [];
  const auto = automationWiring(host, isPg, worker, fillPrefixes(graph.providers), workflows);
  const ruleHost = resolveRuleHost(host, isPg, override);
  const g = mergeAutomation(graph, auto);
  const ids = new Map(g.providers.map(({ owner }) => [owner, owner === "graph-operations" ? "graph" : owner]));
  for (const id of ids.values()) available.add(id);
  for (const id of OPTIONAL_UI_SLOTS) available.add(id);
  const allowRegistration = graphMode !== "none";
  const validator = createContractValidator({
    mode: process.env.MADARCH_CONTRACT_MODE === "strict" ? "strict" : "boundary",
  });
  const ops = createOperations({
    host,
    validator,
    startup,
    providers: [...g.providers, ...start.providers, ...auto.providers],
    allowRegistration,
    ...receiptOpt(graphMode, onReceipt),
    ...(ruleHost ? { ruleHost } : {}),
    providerAvailability: (workspaceId) =>
      availability(ids, start.workspace.enabledPlugins(workspaceId), serve, g.legacyOwners),
  });
  return { g, start, ops, validator, opProvides: operationsProvided(allowRegistration, Boolean(ruleHost)) };
}
