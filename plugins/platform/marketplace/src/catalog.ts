import type { CatalogItem, CatalogSnapshot } from "@madarch/contract-marketplace";
import type { MarketplaceFiles } from "@madarch/contract-marketplace-files";
import type { NetworkGateway } from "@madarch/contract-network";
import { readLocalIndex, type ExternalSource } from "./sources.ts";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v.trim() ? v.trim() : fallback);

function members(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item: unknown) => typeof item !== "string" || !item.trim()))
    throw new Error(`Invalid catalog ${field}`);
  const ids = (value as string[]).map((item) => item.trim());
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate catalog ${field}`);
  return Object.freeze(ids);
}

export function assertUniqueCatalog(items: readonly CatalogItem[]): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.id)) throw new Error(`Duplicate catalog ID: ${item.id}`);
    seen.add(item.id);
  }
}

function toTitle(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}

function catalogId(value: unknown, label: string): string {
  const id = str(value);
  if (!id) throw new Error(`Missing catalog ID: ${label}`);
  return id;
}

function buildBuiltinItem(raw: Record<string, unknown>, category: string, dirName: string): CatalogItem {
  const meta = isRecord(raw.madarch) ? raw.madarch : {};
  const kind = category === "preset" || meta.kind === "template" ? "template" : "plugin";
  const id = catalogId(meta.id, `${category}/${dirName}`);
  const plugins = kind === "template" ? members(meta.plugins, "plugins") : undefined;
  const requires = meta.requires === undefined ? undefined : members(meta.requires, "requires");
  const description = str(meta.description, str(raw.description, `${toTitle(category)} ${dirName}`));
  return Object.freeze({
    id,
    packageName: str(raw.name, `@madarch/plugin-${dirName}`),
    title: str(meta.title, toTitle(dirName)),
    description,
    kind,
    category,
    source: "builtin",
    builtin: true,
    ...(plugins ? { plugins } : {}),
    ...(requires ? { requires } : {}),
  });
}

function readPackageItem(
  pkgFile: string,
  category: string,
  dirName: string,
  files: MarketplaceFiles,
): CatalogItem | undefined {
  if (!files.exists(pkgFile)) return undefined;
  const raw = files.readJson(pkgFile);
  if (!isRecord(raw)) throw new Error(`Invalid catalog manifest: ${pkgFile}`);
  return buildBuiltinItem(raw, category, dirName);
}

function listSubdirs(dir: string, files: MarketplaceFiles): readonly string[] {
  return files.exists(dir) ? files.listDirs(dir) : [];
}

export function readBuiltinCatalog(pluginsRoot: string, files: MarketplaceFiles): CatalogSnapshot {
  const templates: CatalogItem[] = [];
  const plugins: CatalogItem[] = [];
  for (const category of listSubdirs(pluginsRoot, files)) {
    const catDir = files.join(pluginsRoot, category);
    for (const name of listSubdirs(catDir, files)) {
      const pkgFile = files.join(catDir, name, "package.json");
      const item = readPackageItem(pkgFile, category, name, files);
      if (!item) continue;
      if (item.kind === "template") templates.push(item);
      else plugins.push(item);
    }
  }
  assertUniqueCatalog([...templates, ...plugins]);
  return Object.freeze({ templates: Object.freeze(templates), plugins: Object.freeze(plugins) });
}

function parseExternalItem(raw: unknown, kind: "template" | "plugin", sourceId: string): CatalogItem {
  if (!isRecord(raw)) throw new Error("Invalid catalog item");
  const id = str(raw.id);
  if (!id) throw new Error("Invalid catalog item");
  const plugins = kind === "template" ? members(raw.plugins, "plugins") : undefined;
  const requires = raw.requires === undefined ? undefined : members(raw.requires, "requires");
  const defaultCategory = kind === "template" ? "preset" : "external";
  return Object.freeze({
    id,
    packageName: str(raw.packageName, id),
    title: str(raw.title, toTitle(id)),
    description: str(raw.description, id),
    kind,
    category: str(raw.category, defaultCategory),
    source: sourceId,
    builtin: false,
    ...(plugins ? { plugins } : {}),
    ...(requires ? { requires } : {}),
  });
}

function parseExternalArray(value: unknown, kind: "template" | "plugin", sourceId: string): readonly CatalogItem[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value)) throw new Error("Invalid catalog array");
  return Object.freeze(value.map((item) => parseExternalItem(item, kind, sourceId)));
}

const isRemoteIndex = (url: string): boolean => /^https?:\/\//i.test(url);
const decodeUtf8 = new TextDecoder();

async function readRemoteIndex(url: string, signal: AbortSignal, gateway: NetworkGateway): Promise<unknown> {
  const res = await gateway.request({ url, method: "GET", signal });
  if (res.status < 200 || res.status >= 300) throw new Error(`Index HTTP ${String(res.status)}`);
  return JSON.parse(decodeUtf8.decode(res.body)) as unknown;
}

export async function loadExternalIndex(
  source: ExternalSource,
  signal: AbortSignal,
  gateway: NetworkGateway,
  files: MarketplaceFiles,
): Promise<CatalogSnapshot> {
  const raw = isRemoteIndex(source.url)
    ? await readRemoteIndex(source.url, signal, gateway)
    : readLocalIndex(source.url, files);
  if (!isRecord(raw)) throw new Error("Invalid external index");
  return Object.freeze({
    templates: parseExternalArray(raw.templates, "template", source.id),
    plugins: parseExternalArray(raw.plugins, "plugin", source.id),
  });
}
