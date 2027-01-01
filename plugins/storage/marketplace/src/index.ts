import {
  marketplaceFiles,
  type MarketplaceFiles,
  type MarketplacePackage,
  type MarketplaceSourceRecord,
} from "@madarch/contract-marketplace-files";
import type { Plugin } from "@madarch/plugin-api";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
interface JsonObject {
  readonly [key: string]: JsonValue;
}
type RawDocument = ReturnType<MarketplaceFiles["readLocalIndex"]>;
const str = (value: JsonValue | undefined, fallback = ""): string =>
  typeof value === "string" && value.trim() ? value.trim() : fallback;
const isObject = (value: JsonValue): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const isArray = (value: JsonValue): value is readonly JsonValue[] => Array.isArray(value);

function isJsonValue(root: RawDocument): root is JsonValue {
  const pending = [root];
  while (pending.length) {
    const value = pending.pop();
    if (value === null) continue;
    if (typeof value !== "object") {
      if (!["boolean", "number", "string"].includes(typeof value)) return false;
      continue;
    }
    const children: readonly RawDocument[] = Array.isArray(value) ? value : Object.values(value);
    for (const child of children) pending.push(child);
  }
  return true;
}
function readJson(file: string): JsonValue {
  const value: RawDocument = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!isJsonValue(value)) throw new Error("Invalid marketplace JSON document");
  return value;
}

function writeJson(file: string, value: readonly MarketplaceSourceRecord[]): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(tmp, file);
}

function listDirs(dir: string): readonly string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

function decodeSource(value: JsonValue): readonly MarketplaceSourceRecord[] {
  if (!isObject(value)) return [];
  const id = str(value["id"]);
  const url = str(value["url"]);
  return id && url ? [Object.freeze({ id, url, label: str(value["label"], id) })] : [];
}
function readSources(file: string | undefined): readonly MarketplaceSourceRecord[] {
  if (!file || !fs.existsSync(file)) return [];
  const raw = readJson(file);
  return isArray(raw) ? Object.freeze(raw.flatMap(decodeSource)) : [];
}

function readPackageLocales(pkgDir: string): JsonObject | undefined {
  const localesDir = path.join(pkgDir, "locales");
  if (!fs.existsSync(localesDir)) return undefined;
  const entries = fs
    .readdirSync(localesDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((entry) => [entry.name.slice(0, -5), readJson(path.join(localesDir, entry.name))] as const);
  return entries.length ? Object.freeze(Object.fromEntries(entries)) : undefined;
}

function readPackages(pluginsRoot: string): readonly MarketplacePackage[] {
  const out: MarketplacePackage[] = [];
  for (const category of listDirs(pluginsRoot)) {
    const catDir = path.join(pluginsRoot, category);
    for (const dirName of listDirs(catDir)) {
      const pkgDir = path.join(catDir, dirName);
      const pkgFile = path.join(pkgDir, "package.json");
      if (!fs.existsSync(pkgFile)) continue;
      const locales = readPackageLocales(pkgDir);
      out.push(Object.freeze({ category, dirName, manifest: readJson(pkgFile), ...(locales ? { locales } : {}) }));
    }
  }
  return Object.freeze(out);
}

function readLocalIndex(url: string): JsonValue {
  return readJson(url.startsWith("file://") ? fileURLToPath(url) : url);
}

export function createMarketplaceStorage() {
  const storage: MarketplaceFiles = {
    readSources,
    writeSources: (file, sources) => {
      if (file) writeJson(file, sources);
    },
    readPackages,
    readLocalIndex,
  };
  const plugin: Plugin = {
    manifest: {
      version: "0.1.0",
      id: "marketplace-storage",
      requires: [],
      provides: [marketplaceFiles],
    },
    setup(ctx) {
      ctx.provide(marketplaceFiles, storage);
    },
  };
  return { plugin, storage };
}
