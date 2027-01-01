import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  ARCHIFY_ERD_RENDERER,
  ARCHIFY_RENDERER,
  archifyVendorCandidates,
  archifyVendorFolder,
  unpackArchifyVendor,
} from "./vendor.ts";
import { normalizeArchifyDocument } from "./normalize.ts";
import { isJsonValue, type JsonValue } from "@madarch/contract-object";
import { embeddedArchifyVendor } from "./vendor-macro.ts" with { type: "macro" };

const EMBEDDED_VENDOR = embeddedArchifyVendor();
let cachedEmbeddedVendor: string | undefined;
let cleanupRegistered = false;

interface ArchifyRenderResult {
  readonly html: string;
  readonly svg?: string;
}

function runRendererProcess(
  runtime: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const env = { ...process.env, BUN_BE_BUN: "1" };
    execFile(
      runtime,
      [...args],
      { cwd, timeout: timeoutMs, env, ...(signal ? { signal } : {}) },
      (err, _out, stderr) => {
        if (!err) {
          resolve();
          return;
        }
        const detail = stderr.trim();
        reject(new Error(detail ? `Archify renderer failed: ${detail}` : err.message));
      },
    );
  });
}

function extractSvg(html: string): string | undefined {
  const match = /<svg\b[\s\S]*?<\/svg>/i.exec(html);
  return match ? match[0] : undefined;
}

function ensureEmbeddedVendor(entry: readonly string[]): string | undefined {
  if (!EMBEDDED_VENDOR) return undefined;
  if (cachedEmbeddedVendor && existsSync(join(cachedEmbeddedVendor, ...entry))) return cachedEmbeddedVendor;
  const folder = mkdtempSync(join(tmpdir(), "madarch-archify-vendor-"));
  try {
    unpackArchifyVendor(EMBEDDED_VENDOR, folder);
    cachedEmbeddedVendor = folder;
    if (!cleanupRegistered) {
      cleanupRegistered = true;
      process.once("exit", () => {
        if (cachedEmbeddedVendor) rmSync(cachedEmbeddedVendor, { recursive: true, force: true });
      });
    }
    return folder;
  } catch (err) {
    rmSync(folder, { recursive: true, force: true });
    throw err;
  }
}

function resolveVendor(entry: readonly string[]): string {
  const vendor = archifyVendorFolder(process.env, entry) ?? ensureEmbeddedVendor(entry);
  if (!vendor) {
    throw new Error(`Vendored archify renderer not found (looked in ${archifyVendorCandidates().join(", ")})`);
  }
  const absoluteVendor = resolve(vendor);
  if (!existsSync(join(absoluteVendor, ...entry))) {
    throw new Error(`Archify renderer entry not found: ${entry.join("/")}`);
  }
  return absoluteVendor;
}

export function isArchifyJsonObject(value: object): value is Readonly<Record<string, JsonValue>> {
  return !Array.isArray(value) && isJsonValue(value);
}

function requireJsonDocument(document: Parameters<typeof renderArchifyDocument>[0]) {
  if (!isArchifyJsonObject(document)) throw new Error("Archify document must be a JSON object");
  return document;
}

export async function renderArchifyDocument(
  document: object,
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<ArchifyRenderResult> {
  const entry = "diagram_type" in document && document.diagram_type === "erd" ? ARCHIFY_ERD_RENDERER : ARCHIFY_RENDERER;
  const vendor = resolveVendor(entry);
  const folder = mkdtempSync(join(tmpdir(), "madarch-archify-"));
  try {
    const input = join(folder, "document.json");
    const output = join(folder, "diagram.html");
    writeFileSync(input, JSON.stringify(normalizeArchifyDocument(requireJsonDocument(document))));
    const script = join(vendor, ...entry);
    await runRendererProcess(
      process.execPath,
      [script, input, output],
      folder,
      options.timeoutMs ?? 30_000,
      options.signal,
    );
    if (!existsSync(output)) throw new Error("Archify renderer produced no output file");
    const html = readFileSync(output, "utf8");
    const svg = extractSvg(html);
    return svg ? { html, svg } : { html };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
