import fs from "node:fs";
import path from "node:path";
import { assertNoControlChars, assertSafeJsonObject, assertSafeRelativePath, isPathWithinDir } from "./security.ts";

export type PluginScanMeta = {
  packageName: string | null;
  slot: string | null;
  componentIds: string[];
  storyFiles: string[];
};

const STORY_FILE_RE = /\.stories\.(?:ts|tsx|mdx)$/i;
const COMPONENT_ID_RE = /\bcomponentId\s*:\s*["']([a-zA-Z0-9._-]+)["']/g;
const SLOT_RE = /\bslot\s*:\s*["']([a-zA-Z0-9._-]+)["']/g;
const SKIP_DIRS = new Set(["node_modules", "dist"]);
const MAX_SCAN_DEPTH = 4;
const MAX_META_BYTES = 64 * 1024;
const EMPTY_META: PluginScanMeta = { packageName: null, slot: null, componentIds: [], storyFiles: [] };

function readBoundedFileIfSafe(baseDir: string, filePath: string, label: string): string | null {
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(filePath);
  } catch {
    return null;
  }
  if (stat.isSymbolicLink() || !isPathWithinDir(baseDir, filePath)) {
    throw new Error(`Symlink rejected in plugin directory: "${label}"`);
  }
  if (!stat.isFile()) return null;
  if (stat.size > MAX_META_BYTES) {
    throw new Error(`Plugin metadata file exceeds ${String(MAX_META_BYTES)} bytes: "${label}"`);
  }
  return fs.readFileSync(filePath, "utf8");
}

function readPackageName(pluginDir: string, plugin: string): string | null {
  const raw = readBoundedFileIfSafe(pluginDir, path.join(pluginDir, "package.json"), `${plugin}/package.json`);
  if (raw === null) return null;
  const parsed = assertSafeJsonObject(JSON.parse(raw), `${plugin}/package.json`);
  if (typeof parsed.name !== "string" || parsed.name.trim().length === 0) return null;
  return assertNoControlChars(parsed.name.trim(), `${plugin}/package.json.name`);
}

function extractUniqueMatches(text: string, pattern: RegExp): string[] {
  const found = new Set<string>();
  const re = new RegExp(pattern.source, pattern.flags);
  for (const match of text.matchAll(re)) if (match[1]) found.add(match[1]);
  return [...found].sort();
}

function handleDirEntry(entry: fs.Dirent, pluginDir: string, currentDir: string, depth: number, out: string[]): void {
  if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) return;
  const full = path.join(currentDir, entry.name);
  const rel = path.posix.normalize(path.relative(pluginDir, full).replaceAll("\\", "/"));
  if (entry.isSymbolicLink() || !isPathWithinDir(pluginDir, full)) {
    throw new Error(`Symlink rejected in plugin directory: "${rel}"`);
  }
  if (entry.isDirectory()) collectStoryFiles(pluginDir, full, depth + 1, out);
  else if (entry.isFile() && STORY_FILE_RE.test(entry.name)) out.push(assertSafeRelativePath(rel, "story path"));
}

function collectStoryFiles(pluginDir: string, currentDir: string, depth: number, out: string[]): void {
  if (depth > MAX_SCAN_DEPTH) return;
  const entries = fs.readdirSync(currentDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) handleDirEntry(entry, pluginDir, currentDir, depth, out);
}

export function scanPluginDir(pluginsDir: string, plugin: string): PluginScanMeta {
  const pluginDir = path.join(pluginsDir, plugin);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(pluginDir);
  } catch {
    return { ...EMPTY_META, componentIds: [], storyFiles: [] };
  }
  if (stat.isSymbolicLink() || !isPathWithinDir(pluginsDir, pluginDir)) {
    throw new Error(`Symlink rejected in plugins directory: "${plugin}"`);
  }
  if (!stat.isDirectory()) return { ...EMPTY_META, componentIds: [], storyFiles: [] };
  const storyFiles: string[] = [];
  collectStoryFiles(pluginDir, pluginDir, 0, storyFiles);
  const text = readBoundedFileIfSafe(pluginDir, path.join(pluginDir, "src", "index.ts"), `${plugin}/src/index.ts`);
  const slots = text === null ? [] : extractUniqueMatches(text, SLOT_RE);
  const componentIds = text === null ? [] : extractUniqueMatches(text, COMPONENT_ID_RE);
  return {
    packageName: readPackageName(pluginDir, plugin),
    slot: slots[0] ?? null,
    componentIds,
    storyFiles: storyFiles.sort(),
  };
}
