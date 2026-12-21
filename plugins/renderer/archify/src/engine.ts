import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ARCHIFY_ERD_RENDERER,
  ARCHIFY_RENDERER,
  archifyVendorCandidates,
  archifyVendorFolder,
  copyArchifyVendor,
} from "./vendor.ts";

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

export async function renderArchifyDocument(
  document: Record<string, unknown>,
  options: { readonly timeoutMs?: number; readonly signal?: AbortSignal } = {},
): Promise<ArchifyRenderResult> {
  const entry = document["diagram_type"] === "erd" ? ARCHIFY_ERD_RENDERER : ARCHIFY_RENDERER;
  const vendor = archifyVendorFolder(process.env, entry);
  if (!vendor) {
    throw new Error(`Vendored archify renderer not found (looked in ${archifyVendorCandidates().join(", ")})`);
  }
  const folder = mkdtempSync(join(tmpdir(), "madarch-archify-"));
  try {
    const input = join(folder, "document.json");
    const output = join(folder, "diagram.html");
    writeFileSync(input, JSON.stringify(document));
    copyArchifyVendor(vendor, join(folder, "archify"));
    const script = join(folder, "archify", ...entry);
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
