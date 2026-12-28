import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const ARCHIFY_RENDERER = ["renderers", "architecture", "render-architecture.mjs"] as const;
export const ARCHIFY_ERD_RENDERER = ["renderers", "erd", "render-erd.mjs"] as const;

const ROOT = dirname(dirname(dirname(dirname(dirname(fileURLToPath(import.meta.url))))));
const DEFAULT_VENDOR_DIR = join(ROOT, "vendor", "archify");

export function archifyVendorCandidates(env: Readonly<Record<string, string | undefined>> = process.env): string[] {
  const candidates: string[] = [DEFAULT_VENDOR_DIR];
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

function collectTree(base: string, current: string, out: Record<string, string>): void {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const full = join(current, entry.name);
    if (entry.isDirectory()) {
      collectTree(base, full, out);
    } else {
      const rel = relative(base, full).split(sep).join("/");
      out[rel] = readFileSync(full).toString("base64");
    }
  }
}

function isSafeRelativePath(rel: string): boolean {
  if (!rel || rel.startsWith("/") || rel.startsWith("\\") || rel.includes("\0")) return false;
  return !rel.split(/[\\/]/).some((part) => part === ".." || part === "");
}

export function packArchifyVendor(source: string = DEFAULT_VENDOR_DIR): string {
  const files: Record<string, string> = {};
  collectTree(source, source, files);
  return JSON.stringify(files);
}

export function unpackArchifyVendor(encoded: string, destination: string): void {
  const files = JSON.parse(encoded) as Record<string, string>;
  mkdirSync(destination, { recursive: true });
  for (const [rel, data] of Object.entries(files)) {
    if (!isSafeRelativePath(rel)) throw new Error(`Invalid embedded archify path: ${rel}`);
    const target = join(destination, ...rel.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, Buffer.from(data, "base64"));
  }
}

export function copyArchifyVendor(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  copyTree(source, destination);
}
