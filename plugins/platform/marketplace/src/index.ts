import { marketplaceCatalog, type CatalogItem, type CatalogSnapshot } from "@madarch/contract-marketplace";
import {
  marketplaceFiles,
  type MarketplaceFiles as Files,
  type MarketplaceSourceRecord,
} from "@madarch/contract-marketplace-files";
import { network, type NetworkGateway } from "@madarch/contract-network";
import type { Plugin, ServiceToken } from "@madarch/plugin-api";
import type { OperationProvider, OperationSpec } from "@madarch/contract-operations";
import { assertUniqueCatalog, isRecord, loadExternalIndex, readBuiltinCatalog } from "./catalog.ts";
import { addSourceSchema, listSchema } from "./marketplace.operation-schemas.ts";
export { readBuiltinCatalog } from "./catalog.ts";
const serviceToken = <T>(name: string): ServiceToken<T> => ({ name, version: "1.0.0" });
export const marketplaceOperations = serviceToken<OperationProvider>("operations.provider.marketplace");
interface MarketOpts {
  readonly pluginsRoot: string;
  readonly builtin?: CatalogSnapshot;
  readonly sourcesFile?: string;
  readonly initialSources?: readonly MarketplaceSourceRecord[];
}
type GetNetwork = () => NetworkGateway;
type GetFiles = () => Files;
const isNonEmpty = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const fail = (message: string): never => {
  throw new Error(message);
};
const filesOrThrow = (s: Files | undefined): Files => s ?? fail("Marketplace files storage unavailable");
const isValidKind = (v: unknown): v is "all" | "templates" | "plugins" =>
  v === "all" || v === "templates" || v === "plugins";
function parseList(input: unknown): { readonly kind: "all" | "templates" | "plugins"; readonly source?: string } {
  if (input === undefined) return { kind: "all" };
  if (!isRecord(input)) throw new Error("Expected object");
  const kind = input.kind ?? "all";
  if (!isValidKind(kind)) throw new Error("Invalid kind");
  const source = isNonEmpty(input.source) ? input.source.trim() : undefined;
  return { kind, ...(source ? { source } : {}) };
}
function parseAddSource(input: unknown): MarketplaceSourceRecord {
  if (!isRecord(input) || !isNonEmpty(input.id) || !isNonEmpty(input.url)) throw new Error("Invalid source");
  const id = input.id.trim();
  if (id === "builtin") throw new Error("Reserved source ID");
  const url = input.url.trim();
  const label = isNonEmpty(input.label) ? input.label.trim() : id;
  return Object.freeze({ id, url, label });
}
async function collectCatalog(
  opts: MarketOpts,
  files: Files,
  sources: readonly MarketplaceSourceRecord[],
  signal: AbortSignal,
  gateway: NetworkGateway,
): Promise<{ templates: CatalogItem[]; plugins: CatalogItem[] }> {
  const builtin = opts.builtin ?? readBuiltinCatalog(opts.pluginsRoot, files);
  const templates = [...builtin.templates];
  const plugins = [...builtin.plugins];
  for (const source of sources) {
    const ext = await loadExternalIndex(source, signal, gateway, files);
    templates.push(...ext.templates);
    plugins.push(...ext.plugins);
  }
  assertUniqueCatalog([...templates, ...plugins]);
  return { templates, plugins };
}
const filterItems = (items: readonly CatalogItem[], source?: string): readonly CatalogItem[] =>
  source ? items.filter((item) => item.source === source) : items;
function listOp(opts: MarketOpts, src: MarketplaceSourceRecord[], net: GetNetwork, files: GetFiles): OperationSpec {
  return {
    name: "marketplace.list",
    description: "List built-in and external templates and plugins without executing plugin code",
    locales: { en: { title: "List marketplace items" }, ru: { title: "Список каталога расширений" } },
    permission: "marketplace.read",
    scope: "app",
    mode: "read",
    inputSchema: listSchema,
    optionalInput: true,
    validate: (input) => {
      parseList(input);
      return true;
    },
    inputDescription: "Optional { kind?: all|templates|plugins, source?: string }",
    inputExample: { kind: "all" },
    handler: async (input, ctx) => {
      const parsed = parseList(input);
      const current = files();
      const all = await collectCatalog(opts, current, src, ctx.signal, net());
      if (files() !== current) throw new Error("Marketplace files storage changed. Retry the request.");
      return {
        templates: parsed.kind === "plugins" ? [] : filterItems(all.templates, parsed.source),
        plugins: parsed.kind === "templates" ? [] : filterItems(all.plugins, parsed.source),
        sources: Object.freeze([...src]),
      };
    },
  };
}
function addSource(opts: MarketOpts, src: MarketplaceSourceRecord[], net: GetNetwork, files: GetFiles): OperationSpec {
  return {
    name: "marketplace.add-source",
    description: "Register an external JSON plugin index or repository",
    locales: { en: { title: "Add marketplace source" }, ru: { title: "Добавление источника расширений" } },
    permission: "marketplace.write",
    scope: "app",
    mode: "write",
    inputSchema: addSourceSchema,
    validate: (input) => {
      parseAddSource(input);
      return true;
    },
    inputDescription: "Object with id, url (path or http/https), and optional label",
    inputExample: { id: "team", url: "https://example.com/plugins.json", label: "Team catalog" },
    handler: async (input, ctx) => {
      const source = parseAddSource(input);
      const previous = [...src];
      const next = [...previous.filter((item) => item.id !== source.id), source];
      const current = files();
      const catalog = await collectCatalog(opts, current, next, ctx.signal, net());
      ctx.signal.throwIfAborted();
      if (files() !== current) throw new Error("Marketplace files storage changed. Retry the request.");
      if (previous.length !== src.length || previous.some((item, i) => item !== src[i]))
        throw new Error("Catalog sources changed. Retry the request.");
      current.writeSources(opts.sourcesFile, next);
      src.splice(0, src.length, ...next);
      const count = (items: readonly CatalogItem[]) => items.filter((item) => item.source === source.id).length;
      return {
        outcome: "committed" as const,
        value: { source, templates: count(catalog.templates), plugins: count(catalog.plugins) },
      };
    },
  };
}
interface Cache {
  builtin?: CatalogSnapshot | undefined;
}
function marketplaceService(
  opts: MarketOpts,
  src: MarketplaceSourceRecord[],
  net: GetNetwork,
  getFiles: GetFiles,
  cache: Cache,
) {
  return {
    catalog: async (signal: AbortSignal) => {
      const previous = [...src];
      const current = getFiles();
      const snapshot = await collectCatalog(opts, current, previous, signal, net());
      if (getFiles() !== current) throw new Error("Marketplace files storage changed. Retry the request.");
      if (previous.length !== src.length || previous.some((item, i) => item !== src[i]))
        throw new Error("Catalog sources changed. Retry the request.");
      return snapshot;
    },
    builtin: () => {
      const files = getFiles();
      return (cache.builtin ??= opts.builtin ?? readBuiltinCatalog(opts.pluginsRoot, files));
    },
  };
}
export function createMarketplace(opts: MarketOpts) {
  let gateway: NetworkGateway | undefined;
  const net = (): NetworkGateway => gateway ?? fail("Missing network gateway");
  const src: MarketplaceSourceRecord[] = [];
  const cache: Cache = {};
  let getFiles: () => Files = () => filesOrThrow(undefined);
  const service = marketplaceService(opts, src, net, () => getFiles(), cache);
  const plugin: Plugin = {
    manifest: {
      id: "marketplace",
      description: "Built-in and external plugin and template catalog",
      requires: [network.name, marketplaceFiles.name],
      provides: [marketplaceOperations.name, marketplaceCatalog.name],
    },
    setup(ctx) {
      cache.builtin = undefined;
      const filesLookup = () => (ctx.signal.aborted ? undefined : ctx.get(marketplaceFiles));
      const networkLookup = () => (ctx.signal.aborted ? undefined : ctx.get(network));
      const currentFiles = filesOrThrow(filesLookup());
      const currentGateway = networkLookup();
      if (!currentGateway) throw new Error("Missing network gateway");
      if (opts.sourcesFile !== undefined) src.splice(0, src.length, ...currentFiles.readSources(opts.sourcesFile));
      for (const extra of opts.initialSources ?? []) if (!src.some((item) => item.id === extra.id)) src.push(extra);
      const lookupFiles = () => filesOrThrow(filesLookup());
      getFiles = lookupFiles;
      gateway = currentGateway;
      ctx.effect(() => () => {
        if (getFiles === lookupFiles) getFiles = () => filesOrThrow(undefined);
        if (gateway === currentGateway) gateway = undefined;
      });
      ctx.provide(marketplaceCatalog, service);
      const operations = [listOp(opts, src, net, getFiles), addSource(opts, src, net, getFiles)];
      ctx.provide(marketplaceOperations, Object.freeze({ owner: "marketplace", prefix: "marketplace", operations }));
    },
  };
  return { plugin, builtin: service.builtin };
}
