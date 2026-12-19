import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface CatalogItem {
  readonly id: string;
  readonly packageName: string;
  readonly title: string;
  readonly description: string;
  readonly kind: "template" | "plugin";
  readonly category: string;
  readonly source: string;
  readonly builtin: boolean;
  readonly plugins?: readonly string[];
}

export interface ExternalSource {
  readonly id: string;
  readonly url: string;
  readonly label: string;
}

interface CatalogSnapshot {
  readonly templates: readonly CatalogItem[];
  readonly plugins: readonly CatalogItem[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v.trim() ? v.trim() : fallback);

function strList(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) return undefined;
    out.push(item.trim());
  }
  return Object.freeze(out);
}

function toTitle(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((part) => part.slice(0, 1).toUpperCase() + part.slice(1))
    .join(" ");
}

function buildBuiltinItem(raw: Record<string, unknown>, category: string, dirName: string): CatalogItem {
  const meta = isRecord(raw.madarch) ? raw.madarch : {};
  const kind = category === "preset" || meta.kind === "template" ? "template" : "plugin";
  const plugins = strList(meta.plugins);
  const description = str(meta.description, str(raw.description, `${toTitle(category)} ${dirName}`));
  return Object.freeze({
    id: str(meta.id, dirName),
    packageName: str(raw.name, `@madarch/plugin-${dirName}`),
    title: str(meta.title, toTitle(dirName)),
    description,
    kind,
    category,
    source: "builtin",
    builtin: true,
    ...(plugins ? { plugins } : {}),
  });
}

function readPackageItem(pkgFile: string, category: string, dirName: string): CatalogItem | undefined {
  if (!fs.existsSync(pkgFile)) return undefined;
  const raw = JSON.parse(fs.readFileSync(pkgFile, "utf8")) as unknown;
  return isRecord(raw) ? buildBuiltinItem(raw, category, dirName) : undefined;
}

function listSubdirs(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

export function readBuiltinCatalog(pluginsRoot: string): CatalogSnapshot {
  const templates: CatalogItem[] = [];
  const plugins: CatalogItem[] = [];
  for (const category of listSubdirs(pluginsRoot)) {
    const catDir = path.join(pluginsRoot, category);
    for (const name of listSubdirs(catDir)) {
      const item = readPackageItem(path.join(catDir, name, "package.json"), category, name);
      if (!item) continue;
      if (item.kind === "template") templates.push(item);
      else plugins.push(item);
    }
  }
  return Object.freeze({ templates: Object.freeze(templates), plugins: Object.freeze(plugins) });
}

function parseExternalItem(raw: unknown, kind: "template" | "plugin", sourceId: string): CatalogItem {
  if (!isRecord(raw)) throw new Error("Invalid catalog item");
  const id = str(raw.id);
  if (!id) throw new Error("Invalid catalog item");
  const plugins = strList(raw.plugins);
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
  });
}

function parseExternalArray(value: unknown, kind: "template" | "plugin", sourceId: string): readonly CatalogItem[] {
  if (value === undefined) return Object.freeze([]);
  if (!Array.isArray(value)) throw new Error("Invalid catalog array");
  return Object.freeze(value.map((item) => parseExternalItem(item, kind, sourceId)));
}

async function readIndexJson(url: string, signal: AbortSignal): Promise<unknown> {
  if (url.startsWith("http://") || url.startsWith("https://")) {
    const res = await fetch(url, { signal });
    if (!res.ok) throw new Error(`Index HTTP ${String(res.status)}`);
    return (await res.json()) as unknown;
  }
  const filePath = url.startsWith("file://") ? fileURLToPath(url) : url;
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
}

export async function loadExternalIndex(source: ExternalSource, signal: AbortSignal): Promise<CatalogSnapshot> {
  const raw = await readIndexJson(source.url, signal);
  if (!isRecord(raw)) throw new Error("Invalid external index");
  return Object.freeze({
    templates: parseExternalArray(raw.templates, "template", source.id),
    plugins: parseExternalArray(raw.plugins, "plugin", source.id),
  });
}

export function readSources(file: string | undefined): ExternalSource[] {
  if (!file || !fs.existsSync(file)) return [];
  const raw = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (item): item is Record<string, unknown> => isRecord(item) && Boolean(str(item.id)) && Boolean(str(item.url)),
    )
    .map((item) => Object.freeze({ id: str(item.id), url: str(item.url), label: str(item.label) || str(item.id) }));
}

export function writeSources(file: string | undefined, sources: readonly ExternalSource[]): void {
  if (!file) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(sources, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}
