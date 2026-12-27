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

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, fallback = ""): string => (typeof v === "string" && v.trim() ? v.trim() : fallback);

function readJson(file: string): unknown {
  return JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
}

function writeJson(file: string, value: unknown): void {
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

function readSources(file: string | undefined): readonly MarketplaceSourceRecord[] {
  if (!file || !fs.existsSync(file)) return [];
  const raw = readJson(file);
  if (!Array.isArray(raw)) return [];
  return Object.freeze(
    raw
      .filter(
        (item): item is Record<string, unknown> => isRecord(item) && Boolean(str(item.id)) && Boolean(str(item.url)),
      )
      .map((item) => Object.freeze({ id: str(item.id), url: str(item.url), label: str(item.label) || str(item.id) })),
  );
}

function readPackageLocales(pkgDir: string): Readonly<Record<string, unknown>> | undefined {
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

function readLocalIndex(url: string): unknown {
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
