import { marketplaceCatalog, type CatalogItem, type CatalogSnapshot } from "@madarch/contract-marketplace";
import { marketplaceFiles, type MarketplaceFiles } from "@madarch/contract-marketplace-files";
import { network, type NetworkGateway } from "@madarch/contract-network";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { assertUniqueCatalog, loadExternalIndex, readBuiltinCatalog } from "./catalog.ts";
import { readSources, writeSources, type ExternalSource } from "./sources.ts";

export const marketplaceOperations: ServiceToken<OperationProvider> = {
  name: "operations.provider.marketplace",
  version: "1.0.0",
};

interface MarketplaceOptions {
  readonly pluginsRoot: string;
  readonly files: MarketplaceFiles;
  readonly builtin?: CatalogSnapshot;
  readonly sourcesFile?: string;
  readonly initialSources?: readonly ExternalSource[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const LIST_KINDS = new Set(["all", "templates", "plugins"]);

function parseList(input: unknown): { readonly kind: "all" | "templates" | "plugins"; readonly source?: string } {
  if (input === undefined) return { kind: "all" };
  if (!isRecord(input)) throw new Error("Expected object");
  const kind = input.kind ?? "all";
  if (typeof kind !== "string" || !LIST_KINDS.has(kind)) throw new Error("Invalid kind");
  const source = isNonEmpty(input.source) ? input.source.trim() : undefined;
  return { kind: kind as "all" | "templates" | "plugins", ...(source ? { source } : {}) };
}

function parseAddSource(input: unknown): ExternalSource {
  if (!isRecord(input) || !isNonEmpty(input.id) || !isNonEmpty(input.url)) throw new Error("Invalid source");
  const id = input.id.trim();
  if (id === "builtin") throw new Error("Reserved source ID");
  const url = input.url.trim();
  const label = isNonEmpty(input.label) ? input.label.trim() : id;
  return Object.freeze({ id, url, label });
}

async function collectCatalog(
  options: MarketplaceOptions,
  sources: readonly ExternalSource[],
  signal: AbortSignal,
  gateway: NetworkGateway,
): Promise<{ templates: CatalogItem[]; plugins: CatalogItem[] }> {
  const builtin = options.builtin ?? readBuiltinCatalog(options.pluginsRoot, options.files);
  const templates = [...builtin.templates];
  const plugins = [...builtin.plugins];
  for (const source of sources) {
    const ext = await loadExternalIndex(source, signal, gateway, options.files);
    templates.push(...ext.templates);
    plugins.push(...ext.plugins);
  }
  assertUniqueCatalog([...templates, ...plugins]);
  return { templates, plugins };
}

const filterItems = (items: readonly CatalogItem[], source?: string): readonly CatalogItem[] =>
  source ? items.filter((item) => item.source === source) : items;

function listOp(
  options: MarketplaceOptions,
  sources: ExternalSource[],
  getNetwork: () => NetworkGateway,
): OperationSpec {
  return {
    name: "marketplace.list",
    description: "List built-in and external templates and plugins without executing plugin code",
    permission: "marketplace.read",
    scope: "app",
    mode: "read",
    inputSchema: { parse: parseList },
    inputDescription: "Optional { kind?: all|templates|plugins, source?: string }",
    inputExample: { kind: "all" },
    handler: async (input, ctx) => {
      const parsed = input as ReturnType<typeof parseList>;
      const all = await collectCatalog(options, sources, ctx.signal, getNetwork());
      return {
        templates: parsed.kind === "plugins" ? [] : filterItems(all.templates, parsed.source),
        plugins: parsed.kind === "templates" ? [] : filterItems(all.plugins, parsed.source),
        sources: Object.freeze([...sources]),
      };
    },
  };
}

function addSourceOp(
  options: MarketplaceOptions,
  sources: ExternalSource[],
  getNetwork: () => NetworkGateway,
): OperationSpec {
  return {
    name: "marketplace.add-source",
    description: "Register an external JSON plugin index or repository",
    permission: "marketplace.write",
    scope: "app",
    mode: "write",
    inputSchema: { parse: parseAddSource },
    inputDescription: "Object with id, url (path or http/https), and optional label",
    inputExample: { id: "team", url: "https://example.com/plugins.json", label: "Team catalog" },
    handler: async (input, ctx) => {
      const source = input as ExternalSource;
      const previous = [...sources];
      const next = [...previous.filter((item) => item.id !== source.id), source];
      const catalog = await collectCatalog(options, next, ctx.signal, getNetwork());
      ctx.signal.throwIfAborted();
      if (previous.length !== sources.length || previous.some((item, i) => item !== sources[i]))
        throw new Error("Catalog sources changed. Retry the request.");
      writeSources(options.sourcesFile, next, options.files);
      sources.splice(0, sources.length, ...next);
      const count = (items: readonly CatalogItem[]) => items.filter((item) => item.source === source.id).length;
      return {
        outcome: "committed" as const,
        value: { source, templates: count(catalog.templates), plugins: count(catalog.plugins) },
      };
    },
  };
}

export function createMarketplace(options: MarketplaceOptions) {
  let builtin: ReturnType<typeof readBuiltinCatalog> | undefined;
  let gateway: NetworkGateway | undefined;
  const getNetwork = (): NetworkGateway => {
    if (!gateway) throw new Error("Missing network gateway");
    return gateway;
  };
  const sources = readSources(options.sourcesFile, options.files);
  for (const extra of options.initialSources ?? []) {
    if (!sources.some((item) => item.id === extra.id)) sources.push(extra);
  }
  const service = {
    catalog: async (signal: AbortSignal) => {
      const previous = [...sources];
      const snapshot = await collectCatalog(options, previous, signal, getNetwork());
      if (previous.length !== sources.length || previous.some((item, i) => item !== sources[i]))
        throw new Error("Catalog sources changed. Retry the request.");
      return snapshot;
    },
    builtin: () => (builtin ??= options.builtin ?? readBuiltinCatalog(options.pluginsRoot, options.files)),
  };
  const plugin: Plugin = {
    manifest: {
      id: "marketplace",
      description: "Built-in and external plugin and template catalog",
      requires: [network.name, marketplaceFiles.name],
      provides: [marketplaceOperations.name, marketplaceCatalog.name],
    },
    setup(ctx) {
      const resolved = ctx.get(network);
      if (!resolved) throw new Error("Missing network gateway");
      if (!ctx.get(marketplaceFiles)) throw new Error("Marketplace files storage unavailable");
      gateway = resolved;
      ctx.provide(marketplaceCatalog, service);
      const operations = [listOp(options, sources, getNetwork), addSourceOp(options, sources, getNetwork)];
      ctx.provide(marketplaceOperations, Object.freeze({ owner: "marketplace", prefix: "marketplace", operations }));
    },
  };
  return { plugin, builtin: service.builtin };
}
