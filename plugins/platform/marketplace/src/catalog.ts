import type { CatalogItem, CatalogSnapshot, ContractRef } from "@madarch/contract-marketplace";
import type { MarketplaceFiles, MarketplaceSourceRecord } from "@madarch/contract-marketplace-files";
import type { NetworkGateway } from "@madarch/contract-network";
import { contractReference, type ExtensionDeclaration } from "@madarch/plugin-api";

// Storage implementations return raw documents. Decode only fields used by the catalog.
type RawDocument = ReturnType<MarketplaceFiles["readLocalIndex"]>;
type PackageLocales = ReturnType<MarketplaceFiles["readPackages"]>[number]["locales"];
export const isRecord = (value: RawDocument): value is object =>
  typeof value === "object" && value !== null && !isArray(value);
const isArray = (value: RawDocument): value is readonly RawDocument[] => Array.isArray(value);
export const str = (value: RawDocument, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;

function members(value: RawDocument, field: string): readonly string[] {
  if (!isArray(value)) throw new Error(`Invalid catalog ${field}`);
  const ids = value.map((item) => {
    const id = str(item);
    if (!id) throw new Error(`Invalid catalog ${field}`);
    return id;
  });
  if (new Set(ids).size !== ids.length) throw new Error(`Duplicate catalog ${field}`);
  return Object.freeze(ids);
}

function contracts(value: RawDocument, field: string): readonly ContractRef[] | undefined {
  if (value === undefined) return undefined;
  if (!isArray(value)) throw new Error(`Invalid catalog ${field}`);
  try {
    const refs = value.map((item) => Object.freeze(contractReference(item)));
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

function catalogId(value: RawDocument, label: string): string {
  const id = str(value);
  if (!id) throw new Error(`Missing catalog ID: ${label}`);
  return id;
}

function optionalExtId(value: RawDocument): string | undefined {
  if (value === undefined) return undefined;
  const id = str(value);
  if (!id) throw new Error("Invalid catalog extension id");
  return id;
}

function optionalMembers(value: RawDocument): readonly string[] | undefined {
  return value === undefined ? undefined : members(value, "extension formats");
}

function parseExtension(item: RawDocument): ExtensionDeclaration {
  if (!isRecord(item)) throw new Error("Invalid catalog extension");
  const slot = str("slot" in item ? item.slot : undefined);
  if (!slot) throw new Error("Invalid catalog extension slot");
  const id = optionalExtId("id" in item ? item.id : undefined);
  const formats = optionalMembers("formats" in item ? item.formats : undefined);
  return Object.freeze({ slot, ...(id ? { id } : {}), ...(formats ? { formats } : {}) });
}

function parseExtensions(value: RawDocument): readonly ExtensionDeclaration[] | undefined {
  if (value === undefined) return undefined;
  if (!isArray(value)) throw new Error("Invalid catalog extensions");
  return Object.freeze(value.map(parseExtension));
}

type ItemLocaleEntry = { readonly title?: string; readonly description?: string };

function localeTitle(raw: object, fallback: boolean): string {
  const menu = fallback && "menu" in raw ? str(raw.menu) : "";
  return menu || ("title" in raw ? str(raw.title) : "");
}
function localeLabels(title: string, description: string): ItemLocaleEntry {
  return Object.freeze({ ...(title ? { title } : {}), ...(description ? { description } : {}) });
}
function parseLocaleEntry(
  lang: string,
  raw: RawDocument,
  fallback = false,
): readonly [string, ItemLocaleEntry] | undefined {
  const key = lang.trim();
  if (!key || !isRecord(raw)) return undefined;
  const title = localeTitle(raw, fallback);
  const description = "description" in raw ? str(raw.description) : "";
  return title || description ? [key, localeLabels(title, description)] : undefined;
}

function parseItemLocales(
  value: RawDocument,
  fallback?: PackageLocales,
): Readonly<Record<string, ItemLocaleEntry>> | undefined {
  const merged = new Map<string, ItemLocaleEntry>();
  if (fallback) {
    for (const [lang, raw] of Object.entries(fallback)) {
      const entry = parseLocaleEntry(lang, raw, true);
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

function contractMetadata(meta: object) {
  const provides = contracts("provides" in meta ? meta.provides : undefined, "provides");
  const requires = contracts("requires" in meta ? meta.requires : undefined, "requires");
  const optional = contracts("optional" in meta ? meta.optional : undefined, "optional");
  return {
    ...(provides ? { provides } : {}),
    ...(requires ? { requires } : {}),
    ...(optional ? { optional } : {}),
  };
}
function optionalMeta(meta: object, kind: "template" | "plugin", pkgLocales?: PackageLocales) {
  const plugins = kind === "template" ? members("plugins" in meta ? meta.plugins : undefined, "plugins") : undefined;
  const contractMeta = contractMetadata(meta);
  const extensions = parseExtensions("extensions" in meta ? meta.extensions : undefined);
  const locales = parseItemLocales("locales" in meta ? meta.locales : undefined, pkgLocales);
  return {
    ...(plugins ? { plugins } : {}),
    ...contractMeta,
    ...(extensions ? { extensions } : {}),
    ...(locales ? { locales } : {}),
  };
}

const catalogVisibility = (meta: object) =>
  "catalogService" in meta && meta.catalogService === true ? { catalogService: true } : {};

function builtinKind(category: string, meta: object): "template" | "plugin" {
  return category === "preset" || ("kind" in meta && meta.kind === "template") ? "template" : "plugin";
}

function buildBuiltinItem(raw: object, category: string, dirName: string, pkgLocales?: PackageLocales): CatalogItem {
  const candidate = "madarch" in raw ? raw.madarch : undefined;
  const meta = isRecord(candidate) ? candidate : {};
  const kind = builtinKind(category, meta);
  const id = catalogId("id" in meta ? meta.id : undefined, `${category}/${dirName}`);
  const description = str(
    "description" in meta ? meta.description : undefined,
    str("description" in raw ? raw.description : undefined, `${toTitle(category)} ${dirName}`),
  );
  return Object.freeze({
    id,
    packageName: str("name" in raw ? raw.name : undefined, `@madarch/plugin-${dirName}`),
    title: str("title" in meta ? meta.title : undefined, toTitle(dirName)),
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

function externalLabels(raw: object, id: string) {
  return {
    packageName: str("packageName" in raw ? raw.packageName : undefined, id),
    title: str("title" in raw ? raw.title : undefined, toTitle(id)),
    description: str("description" in raw ? raw.description : undefined, id),
  };
}
function parseExternalItem(raw: RawDocument, kind: "template" | "plugin", sourceId: string): CatalogItem {
  if (!isRecord(raw)) throw new Error("Invalid catalog item");
  const id = str("id" in raw ? raw.id : undefined);
  if (!id) throw new Error("Invalid catalog item");
  return Object.freeze({
    id,
    ...externalLabels(raw, id),
    kind,
    category: str("category" in raw ? raw.category : undefined, kind === "template" ? "preset" : "external"),
    source: sourceId,
    builtin: false,
    ...optionalMeta(raw, kind),
  });
}

function parseExternalArray(value: RawDocument, kind: "template" | "plugin", sourceId: string): readonly CatalogItem[] {
  if (value === undefined) return Object.freeze([]);
  if (!isArray(value)) throw new Error("Invalid catalog array");
  return Object.freeze(value.map((item) => parseExternalItem(item, kind, sourceId)));
}

const isRemoteIndex = (url: string): boolean => /^https?:\/\//i.test(url);
const decodeUtf8 = new TextDecoder();

function decodeIndex(raw: RawDocument, sourceId: string): CatalogSnapshot {
  if (!isRecord(raw)) throw new Error("Invalid external index");
  return Object.freeze({
    templates: parseExternalArray("templates" in raw ? raw.templates : undefined, "template", sourceId),
    plugins: parseExternalArray("plugins" in raw ? raw.plugins : undefined, "plugin", sourceId),
  });
}

export async function loadExternalIndex(
  source: MarketplaceSourceRecord,
  signal: AbortSignal,
  gateway: NetworkGateway,
  files: MarketplaceFiles,
): Promise<CatalogSnapshot> {
  if (!isRemoteIndex(source.url)) return decodeIndex(files.readLocalIndex(source.url), source.id);
  const res = await gateway.request({ url: source.url, method: "GET", signal });
  if (res.status < 200 || res.status >= 300) throw new Error(`Index HTTP ${String(res.status)}`);
  const raw: RawDocument = JSON.parse(decodeUtf8.decode(res.body));
  return decodeIndex(raw, source.id);
}
