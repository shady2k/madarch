import fs from "node:fs";
import path from "node:path";
import {
  assertNoControlChars,
  assertSafeCanvasId,
  assertSafeJsonObject,
  assertSafePluginPath,
  assertSafeRelativePath,
  assertSafeRevision,
  isPathWithinDir,
  type JsonObject,
  type JsonValue,
} from "./security.ts";
import type { SnapshotComponent } from "./types.ts";

export type DoopStateRaw = {
  canvasId: string | null;
  components: SnapshotComponent[];
};

function isPlainRecord(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertRegularFileWithin(baseDir: string, candidate: string, label: string): boolean {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(candidate);
  } catch {
    return false;
  }
  if (stat.isSymbolicLink() || !isPathWithinDir(baseDir, candidate)) {
    throw new Error(`Symlink rejected in pull directory: "${label}"`);
  }
  if (!stat.isFile()) throw new Error(`Expected regular file in pull directory: "${label}"`);
  return true;
}

function readOptionalConfigCanvas(
  baseDir: string,
  configPath: string,
  label: string,
  readFile: (p: string) => string,
): string | null {
  if (!assertRegularFileWithin(baseDir, configPath, label)) return null;
  const obj = assertSafeJsonObject(JSON.parse(readFile(configPath)) as JsonValue, label);
  const rawCanvas = obj.canvas;
  if (rawCanvas === undefined || rawCanvas === null) return null;
  if (typeof rawCanvas !== "string") throw new Error(`Expected string for ${label}.canvas`);
  return assertSafeCanvasId(rawCanvas);
}

function optionalText(obj: JsonObject, key: string, label: string): string | null {
  const val = obj[key];
  if (val === undefined || val === null) return null;
  if (typeof val !== "string") throw new Error(`Expected string or null for ${label}.${key}`);
  return assertNoControlChars(val, `${label}.${key}`, key === "description");
}

function parseStateEntry(base: string, raw: JsonValue | undefined, index: number): SnapshotComponent {
  const label = `pull.state.components[${String(index)}]`;
  const safeBase = assertSafeRelativePath(base, `${label}.path`);
  assertSafePluginPath(safeBase);
  const entry = assertSafeJsonObject(raw, label);
  const id = optionalText(entry, "id", label);
  if (!id || id.trim().length === 0) throw new Error(`Expected non-empty string for ${label}.id`);
  const meta = assertSafeJsonObject(entry.meta, `${label}.meta`);
  const name = optionalText(meta, "name", `${label}.meta`);
  if (!name || name.trim().length === 0) throw new Error(`Expected non-empty string for ${label}.meta.name`);
  const description = optionalText(meta, "description", `${label}.meta`);
  const revision = entry.rev !== undefined ? assertSafeRevision(entry.rev, `${label}.rev`) : undefined;
  return { id, name, description, sourcePath: `${safeBase}.html`, revision };
}

export function isDoopStateObject(obj: JsonObject): boolean {
  return isPlainRecord(obj.components);
}

export function isDoopCliEnvelope(obj: JsonObject): boolean {
  return typeof obj.ok === "boolean" && "data" in obj;
}

export function parseDoopStateObject(obj: JsonObject, canvasId: string | null): DoopStateRaw {
  if (!isPlainRecord(obj.components)) throw new Error("Expected object map for pull.components");
  const entries = Object.entries(obj.components).sort(([a], [b]) => a.localeCompare(b));
  const components = entries.map(([base, raw], idx) => parseStateEntry(base, raw, idx));
  return { canvasId, components };
}

export function tryReadDoopDirState(dirPath: string, readFile: (p: string) => string): DoopStateRaw | null {
  const doopDir = path.join(dirPath, ".doop");
  let dirStat: fs.Stats;
  try {
    dirStat = fs.lstatSync(doopDir);
  } catch {
    return null;
  }
  if (dirStat.isSymbolicLink() || !isPathWithinDir(dirPath, doopDir)) {
    throw new Error('Symlink rejected in pull directory: ".doop"');
  }
  if (!dirStat.isDirectory()) return null;
  const statePath = path.join(doopDir, "state.json");
  if (!assertRegularFileWithin(dirPath, statePath, ".doop/state.json")) return null;
  const configPath = path.join(doopDir, "config.json");
  const canvasId = readOptionalConfigCanvas(dirPath, configPath, ".doop/config.json", readFile);
  const stateObj = assertSafeJsonObject(JSON.parse(readFile(statePath)) as JsonValue, ".doop/state.json");
  return parseDoopStateObject(stateObj, canvasId);
}

export function readSiblingDoopCanvas(stateFilePath: string, readFile: (p: string) => string): string | null {
  const parent = path.dirname(stateFilePath);
  if (path.basename(stateFilePath) !== "state.json" || path.basename(parent) !== ".doop") return null;
  return readOptionalConfigCanvas(parent, path.join(parent, "config.json"), "config.json", readFile);
}
