import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import {
  loadExternalIndex,
  readBuiltinCatalog,
  readSources,
  writeSources,
  type CatalogItem,
  type ExternalSource,
} from "./catalog.ts";

export const marketplaceOperations: ServiceToken<OperationProvider> = {
  name: "operations.provider.marketplace.v1",
};

interface MarketplaceOptions {
  readonly pluginsRoot: string;
  readonly sourcesFile?: string;
  readonly initialSources?: readonly ExternalSource[];
  readonly onEnable?: (workspaceId: string, item: CatalogItem) => readonly string[] | Promise<readonly string[]>;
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

function parseEnable(input: unknown): { readonly id: string; readonly kind?: "template" | "plugin" } {
  if (!isRecord(input) || !isNonEmpty(input.id)) throw new Error("Invalid id");
  const kind = input.kind;
  if (kind !== undefined && kind !== "template" && kind !== "plugin") throw new Error("Invalid kind");
  return { id: input.id.trim(), ...(kind ? { kind } : {}) };
}

function parseAddSource(input: unknown): ExternalSource {
  if (!isRecord(input) || !isNonEmpty(input.id) || !isNonEmpty(input.url)) throw new Error("Invalid source");
  const id = input.id.trim();
  const url = input.url.trim();
  const label = isNonEmpty(input.label) ? input.label.trim() : id;
  return Object.freeze({ id, url, label });
}

async function collectCatalog(
  pluginsRoot: string,
  sources: readonly ExternalSource[],
  signal: AbortSignal,
): Promise<{ templates: CatalogItem[]; plugins: CatalogItem[] }> {
  const builtin = readBuiltinCatalog(pluginsRoot);
  const templates = [...builtin.templates];
  const plugins = [...builtin.plugins];
  for (const source of sources) {
    const ext = await loadExternalIndex(source, signal);
    templates.push(...ext.templates);
    plugins.push(...ext.plugins);
  }
  return { templates, plugins };
}

const filterItems = (items: readonly CatalogItem[], source?: string): readonly CatalogItem[] =>
  source ? items.filter((item) => item.source === source) : items;

function listOp(options: MarketplaceOptions, sources: ExternalSource[]): OperationSpec {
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
      const all = await collectCatalog(options.pluginsRoot, sources, ctx.signal);
      return {
        templates: parsed.kind === "plugins" ? [] : filterItems(all.templates, parsed.source),
        plugins: parsed.kind === "templates" ? [] : filterItems(all.plugins, parsed.source),
        sources: Object.freeze([...sources]),
      };
    },
  };
}

function enableOp(options: MarketplaceOptions, sources: ExternalSource[]): OperationSpec {
  return {
    name: "marketplace.enable",
    description: "Enable a built-in or external plugin or template in the current workspace",
    permission: "marketplace.write",
    scope: "workspace",
    mode: "write",
    inputSchema: { parse: parseEnable },
    inputDescription: "Object with id and optional kind (template|plugin)",
    inputExample: { id: "dev-workspace", kind: "template" },
    handler: async (input, ctx) => {
      const { id, kind } = input as ReturnType<typeof parseEnable>;
      const all = await collectCatalog(options.pluginsRoot, sources, ctx.signal);
      const pool =
        kind === "template" ? all.templates : kind === "plugin" ? all.plugins : [...all.templates, ...all.plugins];
      const found = pool.find((item) => item.id === id || item.packageName === id);
      if (!found) throw new Error("Catalog item not found");
      const enabled = options.onEnable ? await options.onEnable(ctx.workspaceId, found) : [found.id];
      return { outcome: "committed" as const, value: { workspaceId: ctx.workspaceId, item: found, plugins: enabled } };
    },
  };
}

function addSourceOp(options: MarketplaceOptions, sources: ExternalSource[]): OperationSpec {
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
      const loaded = await loadExternalIndex(source, ctx.signal);
      const idx = sources.findIndex((item) => item.id === source.id);
      if (idx >= 0) sources[idx] = source;
      else sources.push(source);
      writeSources(options.sourcesFile, sources);
      return {
        outcome: "committed" as const,
        value: { source, templates: loaded.templates.length, plugins: loaded.plugins.length },
      };
    },
  };
}

export function createMarketplace(options: MarketplaceOptions): Plugin {
  return {
    manifest: {
      id: "marketplace",
      description: "Built-in and external plugin and template catalog",
      requires: [],
      provides: [marketplaceOperations.name],
    },
    setup(ctx) {
      const initial = readSources(options.sourcesFile);
      for (const extra of options.initialSources ?? []) {
        if (!initial.some((item) => item.id === extra.id)) initial.push(extra);
      }
      const operations = [listOp(options, initial), enableOp(options, initial), addSourceOp(options, initial)];
      ctx.provide(marketplaceOperations, Object.freeze({ owner: "marketplace", prefix: "marketplace", operations }));
    },
  };
}
