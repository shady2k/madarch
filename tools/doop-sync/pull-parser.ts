import fs from "node:fs";
import path from "node:path";
import {
  isDoopCliEnvelope,
  isDoopStateObject,
  parseDoopStateObject,
  readSiblingDoopCanvas,
  tryReadDoopDirState,
} from "./pull-doop-state.ts";
import { parsePullHtmlMetadata } from "./pull-html.ts";
import type { RevisionWarning } from "./revisions.ts";
import { detectRevisionWarnings } from "./revisions.ts";
import {
  assertNoControlChars,
  assertSafeCanvasId,
  assertSafeJsonObject,
  assertSafePluginPath,
  assertSafeRelativePath,
  assertSafeRevision,
  isPathWithinDir,
} from "./security.ts";
import type { SnapshotComponent } from "./types.ts";

export type ParsedPullResult = {
  canvasId: string | null;
  revision: string | number | null;
  components: SnapshotComponent[];
  revisionWarnings: RevisionWarning[];
};

const MAX_PULL_FILE_BYTES = 512 * 1024;
const META_CANDIDATES = ["manifest.json", "components.json", "index.json", "doop.json"] as const;

function readBoundedFile(filePath: string): string {
  assertSafePluginPath(filePath);
  if (fs.statSync(filePath).size > MAX_PULL_FILE_BYTES) {
    throw new Error(`Pull metadata file exceeds ${String(MAX_PULL_FILE_BYTES)} bytes: "${filePath}"`);
  }
  return fs.readFileSync(filePath, "utf8");
}

function optionalFieldString(obj: Record<string, unknown>, key: string, label: string): string | null {
  const val = obj[key];
  if (val === undefined || val === null) return null;
  if (typeof val !== "string") throw new Error(`Expected string or null for ${label}.${key}`);
  return val;
}

function requireSafeField(obj: Record<string, unknown>, key: string, label: string): string {
  const val = optionalFieldString(obj, key, label);
  if (!val || val.trim().length === 0) throw new Error(`Expected non-empty string for ${label}.${key}`);
  return assertNoControlChars(val, `${label}.${key}`);
}

function optionalSafePath(obj: Record<string, unknown>, label: string): string | null {
  const raw =
    optionalFieldString(obj, "sourcePath", label) ??
    optionalFieldString(obj, "path", label) ??
    optionalFieldString(obj, "file", label);
  return raw === null ? null : assertSafeRelativePath(raw, `${label}.sourcePath`);
}

function pickRevision(obj: Record<string, unknown>, label: string): string | number | null | undefined {
  if (obj.revision !== undefined) return assertSafeRevision(obj.revision, `${label}.revision`);
  if (obj.rev !== undefined) return assertSafeRevision(obj.rev, `${label}.rev`);
  if (obj.version !== undefined) return assertSafeRevision(obj.version, `${label}.version`);
  return undefined;
}

function parsePullEntry(raw: unknown, index: number): SnapshotComponent {
  const label = `pull.components[${String(index)}]`;
  const obj = assertSafeJsonObject(raw, label);
  const description = optionalFieldString(obj, "description", label);
  if (description !== null) assertNoControlChars(description, `${label}.description`, true);
  return {
    id: requireSafeField(obj, "id", label),
    name: requireSafeField(obj, "name", label),
    description,
    sourcePath: optionalSafePath(obj, label),
    revision: pickRevision(obj, label),
  };
}

function finalizePull(
  canvasId: string | null,
  revision: string | number | null,
  components: SnapshotComponent[],
): ParsedPullResult {
  const safeCanvas = canvasId === null ? null : assertSafeCanvasId(canvasId);
  return { canvasId: safeCanvas, revision, components, revisionWarnings: detectRevisionWarnings(components, revision) };
}

function parseCliEnvelope(obj: Record<string, unknown>): ParsedPullResult {
  if (obj.ok !== true) throw new Error("Doop CLI pull output reports failure or conflict (ok !== true)");
  const data = assertSafeJsonObject(obj.data, "pull.data");
  if (!Array.isArray(data.components)) throw new Error("Expected pull.data.components array");
  return finalizePull(null, null, data.components.map(parsePullEntry));
}

function parsePullObject(obj: Record<string, unknown>, fallbackCanvasId: string | null): ParsedPullResult {
  if (isDoopCliEnvelope(obj)) return parseCliEnvelope(obj);
  if (isDoopStateObject(obj)) {
    const state = parseDoopStateObject(obj, fallbackCanvasId);
    return finalizePull(state.canvasId, null, state.components);
  }
  const canvasId = optionalFieldString(obj, "canvasId", "pull") ?? fallbackCanvasId;
  const revision = assertSafeRevision(obj.revision, "pull.revision") ?? null;
  const list = obj.components ?? obj.frames;
  if (!Array.isArray(list)) throw new Error("Expected pull JSON array or object with components/frames array");
  return finalizePull(canvasId, revision, list.map(parsePullEntry));
}

export function parsePullJson(rawText: string, fallbackCanvasId: string | null = null): ParsedPullResult {
  const parsed: unknown = JSON.parse(rawText);
  if (Array.isArray(parsed)) return finalizePull(fallbackCanvasId, null, parsed.map(parsePullEntry));
  return parsePullObject(assertSafeJsonObject(parsed, "pull"), fallbackCanvasId);
}

function tryReadManifestInDir(dirPath: string): ParsedPullResult | null {
  const state = tryReadDoopDirState(dirPath, readBoundedFile);
  if (state !== null) return finalizePull(state.canvasId, null, state.components);
  for (const candidate of META_CANDIDATES) {
    const full = path.join(dirPath, candidate);
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !isPathWithinDir(dirPath, full)) {
      throw new Error(`Symlink rejected in pull directory: "${candidate}"`);
    }
    return parsePullJson(readBoundedFile(full));
  }
  return null;
}

function parsePullDirectory(dirPath: string): ParsedPullResult {
  const manifest = tryReadManifestInDir(dirPath);
  if (manifest !== null) return manifest;
  const components: SnapshotComponent[] = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (path.extname(entry.name).toLowerCase() !== ".html") continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isSymbolicLink() || !isPathWithinDir(dirPath, full)) {
      throw new Error(`Symlink rejected in pull directory: "${entry.name}"`);
    }
    if (!entry.isFile()) continue;
    const comp = parsePullHtmlMetadata(readBoundedFile(full), entry.name);
    if (comp !== null) components.push(comp);
  }
  return finalizePull(null, null, components);
}

export function parsePullOutput(pullPath: string): ParsedPullResult {
  assertNoControlChars(pullPath, "pull");
  assertSafePluginPath(pullPath);
  const stat = fs.statSync(pullPath);
  if (stat.isDirectory()) return parsePullDirectory(pullPath);
  if (!stat.isFile()) throw new Error(`Pull path must be a regular file or directory: "${pullPath}"`);
  if (path.extname(pullPath).toLowerCase() === ".html") {
    const comp = parsePullHtmlMetadata(readBoundedFile(pullPath), path.basename(pullPath));
    return finalizePull(null, null, comp === null ? [] : [comp]);
  }
  const canvasId = readSiblingDoopCanvas(pullPath, readBoundedFile);
  return parsePullJson(readBoundedFile(pullPath), canvasId);
}
