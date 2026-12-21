import path from "node:path";
import type { createMarketplace } from "@madarch/plugin-marketplace";

type MarketplaceOptions = Parameters<typeof createMarketplace>[0];
type CatalogSnapshot = NonNullable<MarketplaceOptions["builtin"]>;

const COLLECT_CATALOG_SCRIPT = `
import path from "node:path";
import { readBuiltinCatalog } from "./plugins/platform/marketplace/src/catalog.ts";

const root = process.argv[1];
process.stdout.write(JSON.stringify(readBuiltinCatalog(path.join(root, "plugins"))));
`;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCatalogSnapshot(value: unknown): value is CatalogSnapshot {
  return isRecord(value) && Array.isArray(value.templates) && Array.isArray(value.plugins);
}

export function builtinCatalogOption(): { readonly builtin?: CatalogSnapshot } {
  if (Bun.main !== "" || process.env.MADARCH_UI_MACRO_COLLECT === "1") return {};
  const root = path.resolve(import.meta.dirname, "../../..");
  const proc = Bun.spawnSync([process.execPath, "-e", COLLECT_CATALOG_SCRIPT, root], {
    cwd: root,
    env: { ...process.env, MADARCH_UI_MACRO_COLLECT: "1" },
    stdout: "pipe",
    stderr: "pipe",
  });
  if (proc.exitCode !== 0) {
    const stderr = proc.stderr.toString("utf8").trim();
    throw new Error(`Builtin catalog bundling failed (exit ${String(proc.exitCode)}): ${stderr}`);
  }
  const parsed: unknown = JSON.parse(proc.stdout.toString("utf8"));
  if (!isCatalogSnapshot(parsed)) throw new Error("Builtin catalog bundling returned an invalid payload");
  return { builtin: parsed };
}
