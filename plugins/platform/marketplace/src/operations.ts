import type { CatalogItem, CatalogSnapshot } from "@madarch/contract-marketplace";
import type { MarketplaceFiles, MarketplaceSourceRecord } from "@madarch/contract-marketplace-files";
import type { NetworkGateway } from "@madarch/contract-network";
import type { OperationSpec } from "@madarch/contract-operations";
import { assertUniqueCatalog, loadExternalIndex } from "./catalog.ts";

export interface MarketplaceOptions {
  readonly pluginsRoot: string;
  readonly builtin?: CatalogSnapshot;
  readonly sourcesFile?: string;
  readonly initialSources?: readonly MarketplaceSourceRecord[];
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

function parseAddSource(input: unknown): MarketplaceSourceRecord {
  if (!isRecord(input) || !isNonEmpty(input.id) || !isNonEmpty(input.url)) throw new Error("Invalid source");
  const id = input.id.trim();
  if (id === "builtin") throw new Error("Reserved source ID");
  const url = input.url.trim();
  const label = isNonEmpty(input.label) ? input.label.trim() : id;
  return Object.freeze({ id, url, label });
}
export async function collectCatalog(
  files: MarketplaceFiles,
  builtin: CatalogSnapshot,
  sources: readonly MarketplaceSourceRecord[],
  signal: AbortSignal,
  gateway: NetworkGateway,
): Promise<CatalogSnapshot> {
  const templates = [...builtin.templates];
  const plugins = [...builtin.plugins];
  for (const source of sources) {
    const ext = await loadExternalIndex(source, signal, gateway, files);
    templates.push(...ext.templates);
    plugins.push(...ext.plugins);
  }
  assertUniqueCatalog([...templates, ...plugins]);
  return Object.freeze({ templates: Object.freeze(templates), plugins: Object.freeze(plugins) });
}
const filterItems = (items: readonly CatalogItem[], source?: string): readonly CatalogItem[] =>
  source ? items.filter((item) => item.source === source) : items;
type FilesLookup = () => MarketplaceFiles;
type BuiltinLookup = (files: MarketplaceFiles) => CatalogSnapshot;
export function listOp(
  sources: MarketplaceSourceRecord[],
  gateway: () => NetworkGateway,
  files: FilesLookup,
  builtin: BuiltinLookup,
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
      const active = files();
      const all = await collectCatalog(active, builtin(active), [...sources], ctx.signal, gateway());
      if (files() !== active) throw new Error("Marketplace files storage changed. Retry the request.");
      return {
        templates: parsed.kind === "plugins" ? [] : filterItems(all.templates, parsed.source),
        plugins: parsed.kind === "templates" ? [] : filterItems(all.plugins, parsed.source),
        sources: Object.freeze([...sources]),
      };
    },
  };
}
export function addSourceOp(
  options: MarketplaceOptions,
  sources: MarketplaceSourceRecord[],
  gateway: () => NetworkGateway,
  files: FilesLookup,
  builtin: BuiltinLookup,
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
      const source = input as MarketplaceSourceRecord;
      const active = files();
      const previous = [...sources];
      const next = [...previous.filter((item) => item.id !== source.id), source];
      const catalog = await collectCatalog(active, builtin(active), next, ctx.signal, gateway());
      ctx.signal.throwIfAborted();
      if (files() !== active) throw new Error("Marketplace files storage changed. Retry the request.");
      if (previous.length !== sources.length || previous.some((item, i) => item !== sources[i]))
        throw new Error("Catalog sources changed. Retry the request.");
      active.writeSources(options.sourcesFile, next);
      sources.splice(0, sources.length, ...next);
      const count = (items: readonly CatalogItem[]) => items.filter((item) => item.source === source.id).length;
      return {
        outcome: "committed" as const,
        value: { source, templates: count(catalog.templates), plugins: count(catalog.plugins) },
      };
    },
  };
}
