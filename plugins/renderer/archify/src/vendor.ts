import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ARCHIFY_RENDERER = ["renderers", "architecture", "render-architecture.mjs"] as const;
export const ARCHIFY_ERD_RENDERER = ["renderers", "erd", "render-erd.mjs"] as const;

const ROOT = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));

export function archifyVendorCandidates(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const candidates: string[] = [join(ROOT, "vendor", "archify")];
  const custom = env["MADARCH_ARCHIFY_VENDOR"]?.trim();
  if (custom) candidates.unshift(custom);
  return candidates;
}

export function archifyVendorFolder(
  env: Readonly<Record<string, string | undefined>> = process.env,
  entry: readonly string[] = ARCHIFY_RENDERER,
): string | undefined {
  return archifyVendorCandidates(env).find((folder) => existsSync(join(folder, ...entry)));
}

function copyTree(from: string, to: string): void {
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const read = join(from, entry.name);
    const write = join(to, entry.name);
    if (entry.isDirectory()) {
      mkdirSync(write, { recursive: true });
      copyTree(read, write);
    } else {
      mkdirSync(dirname(write), { recursive: true });
      writeFileSync(write, readFileSync(read));
    }
  }
}

export function copyArchifyVendor(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  copyTree(source, destination);
}
