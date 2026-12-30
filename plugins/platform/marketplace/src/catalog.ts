import type { CatalogItem, CatalogSnapshot, ContractRef } from "@madarch/contract-marketplace";
import type { MarketplaceFiles, MarketplaceSourceRecord } from "@madarch/contract-marketplace-files";
import type { NetworkGateway } from "@madarch/contract-network";
import { contractReference, type ExtensionDeclaration } from "@madarch/plugin-api";

export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v.trim() ? v.trim() : fallback);

function members(value: unknown, field: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item: unknown) => typeof item !== "string" || !item.trim()))
    throw new Error(`Invalid catalog ${field}`);
  const ids = (value as string[]).map((item) => item.trim());
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate catalog ${field}`);
  return Object.freeze(ids);
}

function contracts(value: unknown, field: string): readonly ContractRef[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`Invalid catalog ${field}`);
  try {
    const refs = value.map((item: unknown) => Object.freeze(contractReference(item)));
    if (new Set(refs.map((ref) => `${ref.name}@${ref.version}`)).size !== refs.length)
      throw new Error(`Duplicate catalog ${field}`);
    return Object.freeze(refs);
  } catch (error) {
    throw new Error(`Invalid catalog ${field}: ${error instanceof Error ? error.message : String(error)}`);
  }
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

function optionalExtId(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  const id = str(value);
  if (!id) throw new Error("Invalid catalog extension id");
  return id;
}

function parseExtension(item: unknown): ExtensionDeclaration {
  if (!isRecord(item)) throw new Error("Invalid catalog extension");
  const slot = str(item.slot);
  if (!slot) throw new Error("Invalid catalog extension slot");
  const id = optionalExtId(item.id);
  const formats = item.formats === undefined ? undefined : members(item.formats, "extension formats");
  return Object.freeze({ slot, ...(id ? { id } : {}), ...(formats ? { formats } : {}) });
}

function parseExtensions(value: unknown): readonly ExtensionDeclaration[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error("Invalid catalog extensions");
  return Object.freeze(value.map(parseExtension));
}

type ItemLocaleEntry = { readonly title?: string; readonly description?: string };

function parseLocaleEntry(lang: string, raw: unknown): readonly [string, ItemLocaleEntry] | undefined {
  const key = lang.trim();
  if (!key || !isRecord(raw)) return undefined;
  const title = str(raw.title);
  const description = str(raw.description);
  if (!title && !description) return undefined;
  return [key, Object.freeze({ ...(title ? { title } : {}), ...(description ? { description } : {}) })];
}

function parseLocaleFallback(lang: string, raw: unknown): readonly [string, ItemLocaleEntry] | undefined {
  const key = lang.trim();
  if (!key || !isRecord(raw)) return undefined;
  const title = str(raw.menu) || str(raw.title);
  const description = str(raw.description);
  if (!title && !description) return undefined;
  return [key, Object.freeze({ ...(title ? { title } : {}), ...(description ? { description } : {}) })];
}

function parseItemLocales(
  value: unknown,
  fallback?: Readonly<Record<string, unknown>>,
): Readonly<Record<string, ItemLocaleEntry>> | undefined {
  const merged = new Map<string, ItemLocaleEntry>();
  if (fallback) {
    for (const [lang, raw] of Object.entries(fallback)) {
      const entry = parseLocaleFallback(lang, raw);
      if (entry) merged.set(entry[0], entry[1]);
    }
  }
  if (isRecord(value)) {
    for (const [lang, raw] of Object.entries(value)) {
      const entry = parseLocaleEntry(lang, raw);
      if (!entry) continue;
      const prev = merged.get(entry[0]);
      merged.set(entry[0], Object.freeze({ ...prev, ...entry[1] }));
    }
  }
  return merged.size ? Object.freeze(Object.fromEntries(merged)) : undefined;
}

function optionalMeta(
  meta: Record<string, unknown>,
  kind: "template" | "plugin",
  pkgLocales?: Readonly<Record<string, unknown>>,
) {
  const plugins = kind === "template" ? members(meta.plugins, "plugins") : undefined;
  const provides = contracts(meta.provides, "provides");
  const requires = contracts(meta.requires, "requires");
  const optional = contracts(meta.optional, "optional");
  const extensions = parseExtensions(meta.extensions);
  const locales = parseItemLocales(meta.locales, pkgLocales);
  return {
    ...(plugins ? { plugins } : {}),
    ...(provides ? { provides } : {}),
    ...(requires ? { requires } : {}),
    ...(optional ? { optional } : {}),
    ...(extensions ? { extensions } : {}),
    ...(locales ? { locales } : {}),
  };
}

const catalogVisibility = (meta: Record<string, unknown>) =>
  meta.catalogService === true ? { catalogService: true } : {};

function buildBuiltinItem(
  raw: Record<string, unknown>,
  category: string,
  dirName: string,
  pkgLocales?: Readonly<Record<string, unknown>>,
): CatalogItem {
  const meta = isRecord(raw.madarch) ? raw.madarch : {};
  const kind = category === "preset" || meta.kind === "template" ? "template" : "plugin";
  const id = catalogId(meta.id, `${category}/${dirName}`);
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
    ...catalogVisibility(meta),
    ...optionalMeta(meta, kind, pkgLocales),
  });
}

export function readBuiltinCatalog(pluginsRoot: string, files: MarketplaceFiles): CatalogSnapshot {
  const templates: CatalogItem[] = [];
  const plugins: CatalogItem[] = [];
  for (const { category, dirName, manifest, locales } of files.readPackages(pluginsRoot)) {
    if (!isRecord(manifest)) throw new Error(`Invalid catalog manifest: ${category}/${dirName}/package.json`);
    const item = buildBuiltinItem(manifest, category, dirName, locales);
    if (item.kind === "template") templates.push(item);
    else plugins.push(item);
  }
  assertUniqueCatalog([...templates, ...plugins]);
  return Object.freeze({ templates: Object.freeze(templates), plugins: Object.freeze(plugins) });
}

function parseExternalItem(raw: unknown, kind: "template" | "plugin", sourceId: string): CatalogItem {
  if (!isRecord(raw)) throw new Error("Invalid catalog item");
  const id = str(raw.id);
  if (!id) throw new Error("Invalid catalog item");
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
    ...optionalMeta(raw, kind),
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
  source: MarketplaceSourceRecord,
  signal: AbortSignal,
  gateway: NetworkGateway,
  files: MarketplaceFiles,
): Promise<CatalogSnapshot> {
  const raw = isRemoteIndex(source.url)
    ? await readRemoteIndex(source.url, signal, gateway)
    : files.readLocalIndex(source.url);
  if (!isRecord(raw)) throw new Error("Invalid external index");
  return Object.freeze({
    templates: parseExternalArray(raw.templates, "template", source.id),
    plugins: parseExternalArray(raw.plugins, "plugin", source.id),
  });
}
