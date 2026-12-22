import { marketplaceFiles, type MarketplaceFiles } from "@madarch/contract-marketplace-files";
import type { Plugin } from "@madarch/plugin-api";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

export function createMarketplaceStorage() {
  const storage: MarketplaceFiles = {
    exists: (file) => fs.existsSync(file),
    readJson,
    writeJson,
    listDirs,
    join: (...parts) => path.join(...parts),
    localPath: (url) => (url.startsWith("file://") ? fileURLToPath(url) : url),
  };
  const plugin: Plugin = {
    manifest: {
      id: "marketplace-storage",
      description: "Marketplace JSON and plugin catalog file storage",
      requires: [],
      provides: [marketplaceFiles.name],
    },
    setup(ctx) {
      ctx.provide(marketplaceFiles, storage);
    },
  };
  return { plugin, storage };
}
