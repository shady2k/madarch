import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export type InventoryDecision = "keep" | "merge" | "attribute" | "defer";
export type InventoryWave = "wave-0" | "wave-1a" | "wave-1b" | "wave-1c" | "wave-2" | "wave-3";

export interface InventoryEntry {
  readonly legacyId: string;
  readonly legacyPath: string;
  readonly legacyGroup: string;
  readonly entryKind: "type" | "policy";
  readonly domainPack: string;
  readonly wave: InventoryWave;
  readonly decision: InventoryDecision;
  readonly targetId: string | null;
  readonly activeDeclaration: string | null;
  readonly targetFields?: readonly string[];
  readonly sources: readonly string[];
}

export interface LegacyInventoryManifest {
  readonly manifestVersion: string;
  readonly sourceRef: string;
  readonly sourceGlob: string;
  readonly excludedPaths: readonly string[];
  readonly totalEntries: number;
  readonly entries: readonly InventoryEntry[];
}

const VALID_DECISIONS = new Set<InventoryDecision>(["keep", "merge", "attribute", "defer"]);
const VALID_WAVES = new Set<InventoryWave>(["wave-0", "wave-1a", "wave-1b", "wave-1c", "wave-2", "wave-3"]);

export interface InventoryCheckResult {
  readonly totalEntries: number;
  readonly activeChecked: number;
  readonly errors: readonly string[];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasDeclaredField(source: string, field: string): boolean {
  const escaped = escapeRegExp(field);
  // Matches object schema field declaration (`fields: { ... <field>: { ... } }`)
  // or array schema field list (`const FIELDS = [ ... "<field>" ... ]`).
  const objectFieldRe = new RegExp(`(?:^|[\\s,{])${escaped}\\s*:`, "m");
  const arrayFieldRe = new RegExp(`const\\s+FIELDS\\s*=\\s*\\[[\\s\\S]*?"${escaped}"[\\s\\S]*?\\]`, "m");
  const fieldsBlock = /fields\s*:\s*\{([\s\S]*?)\n\s*\},/m.exec(source);
  if (fieldsBlock && objectFieldRe.test(fieldsBlock[1] ?? "")) return true;
  return arrayFieldRe.test(source);
}

function checkAttributeFields(entry: InventoryEntry, source: string, errors: string[]): void {
  const targetFields = entry.targetFields;
  if (!Array.isArray(targetFields) || targetFields.length === 0) {
    errors.push(`${entry.legacyId}: decision "attribute" requires non-empty targetFields`);
    return;
  }
  for (const field of targetFields) {
    if (typeof field !== "string" || !field.trim()) {
      errors.push(`${entry.legacyId}: targetFields contains an empty field name`);
      continue;
    }
    if (!hasDeclaredField(source, field)) {
      errors.push(
        `${entry.legacyId}: activeDeclaration ${entry.activeDeclaration ?? ""} does not declare field "${field}"`,
      );
    }
  }
}

function checkMigratedEntry(root: string, entry: InventoryEntry, errors: string[]): void {
  if (!entry.targetId || !entry.activeDeclaration) {
    errors.push(`${entry.legacyId}: decision "${entry.decision}" requires targetId and activeDeclaration`);
    return;
  }
  const absPath = path.join(root, entry.activeDeclaration);
  if (!fs.existsSync(absPath)) {
    errors.push(`${entry.legacyId}: activeDeclaration not found on disk: ${entry.activeDeclaration}`);
    return;
  }
  const source = fs.readFileSync(absPath, "utf8");
  if (!new RegExp(`prefix:\\s*"${escapeRegExp(entry.targetId)}"`).test(source)) {
    errors.push(
      `${entry.legacyId}: activeDeclaration ${entry.activeDeclaration} does not declare prefix "${entry.targetId}"`,
    );
  }
  if (entry.decision === "attribute") checkAttributeFields(entry, source, errors);
  if (entry.sources.length === 0 || entry.sources.some((s) => typeof s !== "string" || !s.trim())) {
    errors.push(`${entry.legacyId}: migrated entry must carry non-empty sources`);
  }
}

function checkEntryIdentity(
  entry: InventoryEntry,
  seenIds: Set<string>,
  seenPaths: Set<string>,
  errors: string[],
): void {
  if (!entry.legacyId.trim()) errors.push(`Entry missing legacyId: ${entry.legacyPath}`);
  if (seenIds.has(entry.legacyId)) errors.push(`Duplicate legacyId: ${entry.legacyId}`);
  seenIds.add(entry.legacyId);
  if (seenPaths.has(entry.legacyPath)) errors.push(`Duplicate legacyPath: ${entry.legacyPath}`);
  seenPaths.add(entry.legacyPath);
}

function checkEntryMetadata(entry: InventoryEntry, errors: string[]): void {
  if (!entry.domainPack.trim()) errors.push(`${entry.legacyId}: missing domainPack`);
  if (!VALID_DECISIONS.has(entry.decision)) errors.push(`${entry.legacyId}: invalid decision "${entry.decision}"`);
  if (!VALID_WAVES.has(entry.wave)) errors.push(`${entry.legacyId}: invalid wave "${entry.wave}"`);
}

function checkDeferredEntry(entry: InventoryEntry, errors: string[]): void {
  if (entry.targetId !== null) errors.push(`${entry.legacyId}: deferred entry must have targetId=null`);
  if (entry.activeDeclaration !== null) {
    errors.push(`${entry.legacyId}: deferred entry must have activeDeclaration=null`);
  }
  if (entry.targetFields !== undefined) {
    errors.push(`${entry.legacyId}: deferred entry must not carry targetFields`);
  }
}

function isExcludedPath(filePath: string, excludedPaths: readonly string[]): boolean {
  return excludedPaths.some((pattern) =>
    pattern.endsWith("/**") ? filePath.startsWith(pattern.slice(0, -2)) : filePath === pattern,
  );
}

function readGitSnapshot(
  root: string,
  ref: string,
  excludedPaths: readonly string[],
): ReadonlyMap<string, Record<string, unknown>> {
  const files = execFileSync("git", ["ls-tree", "-r", "--name-only", ref, "catalog/"], {
    cwd: root,
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .filter((f) => f.endsWith(".yaml") && !isExcludedPath(f, excludedPaths));
  const input = `${files.map((f) => `${ref}:${f}`).join("\n")}\n`;
  const raw = execFileSync("git", ["cat-file", "--batch"], {
    cwd: root,
    input,
    maxBuffer: 50 * 1024 * 1024,
  });
  const docs = new Map<string, Record<string, unknown>>();
  let offset = 0;
  for (const file of files) {
    const nl = raw.indexOf(10, offset);
    const header = raw.subarray(offset, nl).toString("utf8");
    const size = Number(header.split(" ")[2]);
    const body = raw.subarray(nl + 1, nl + 1 + size).toString("utf8");
    offset = nl + 1 + size + 1;
    const parsed = Bun.YAML.parse(body);
    docs.set(
      file,
      parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {},
    );
  }
  return docs;
}

function expectedSnapshotId(entry: InventoryEntry, doc: Record<string, unknown>): string {
  if (entry.entryKind === "policy") return `policy:${path.basename(entry.legacyPath, ".yaml")}`;
  return typeof doc["id"] === "string" ? doc["id"] : "";
}

function checkSnapshotEntry(
  entry: InventoryEntry,
  docs: ReadonlyMap<string, Record<string, unknown>>,
  sourceRef: string,
  errors: string[],
): void {
  const doc = docs.get(entry.legacyPath);
  if (!doc) {
    errors.push(`${entry.legacyId}: legacyPath not found in snapshot ${sourceRef}: ${entry.legacyPath}`);
    return;
  }
  const expectedId = expectedSnapshotId(entry, doc);
  if (entry.legacyId !== expectedId) {
    errors.push(`${entry.legacyPath}: legacyId mismatch (manifest "${entry.legacyId}", snapshot "${expectedId}")`);
  }
  const expectedSources = Array.isArray(doc["sources"]) ? doc["sources"] : [];
  if (JSON.stringify(entry.sources) !== JSON.stringify(expectedSources)) {
    errors.push(`${entry.legacyId}: sources mismatch against ${sourceRef}:${entry.legacyPath}`);
  }
}

function checkAgainstSnapshot(root: string, manifest: LegacyInventoryManifest, errors: string[]): void {
  let docs: ReadonlyMap<string, Record<string, unknown>>;
  try {
    docs = readGitSnapshot(root, manifest.sourceRef, manifest.excludedPaths);
  } catch (error) {
    errors.push(
      `Failed to read pinned snapshot "${manifest.sourceRef}": ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  if (manifest.entries.length !== docs.size) {
    errors.push(
      `Snapshot "${manifest.sourceRef}" contains ${String(docs.size)} YAML entries, manifest has ${String(manifest.entries.length)}`,
    );
  }
  const seen = new Set<string>();
  for (const entry of manifest.entries) {
    seen.add(entry.legacyPath);
    checkSnapshotEntry(entry, docs, manifest.sourceRef, errors);
  }
  for (const gitPath of docs.keys()) {
    if (!seen.has(gitPath)) errors.push(`Snapshot entry missing from manifest: ${gitPath}`);
  }
}

export function checkLegacyInventory(
  root: string,
  manifestPath = path.join(root, "catalog/legacy-v1-inventory.json"),
): InventoryCheckResult {
  const errors: string[] = [];
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as LegacyInventoryManifest;
  if (manifest.manifestVersion !== "1.0.0") errors.push(`Unexpected manifestVersion: ${manifest.manifestVersion}`);
  if (!manifest.sourceRef.trim()) errors.push("Missing sourceRef");
  if (manifest.totalEntries !== manifest.entries.length) {
    errors.push(
      `totalEntries (${String(manifest.totalEntries)}) !== entries.length (${String(manifest.entries.length)})`,
    );
  }
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  let activeChecked = 0;
  for (const entry of manifest.entries) {
    checkEntryIdentity(entry, seenIds, seenPaths, errors);
    checkEntryMetadata(entry, errors);
    if (entry.decision === "defer") checkDeferredEntry(entry, errors);
    else {
      activeChecked += 1;
      checkMigratedEntry(root, entry, errors);
    }
  }
  if (manifest.sourceRef.trim()) checkAgainstSnapshot(root, manifest, errors);
  return { totalEntries: manifest.entries.length, activeChecked, errors };
}

if (import.meta.main) {
  const result = checkLegacyInventory(process.cwd());
  if (result.errors.length > 0) {
    for (const err of result.errors) console.error(err);
    process.exit(1);
  }
  console.log(
    `Legacy inventory verified: ${String(result.totalEntries)} entries (${String(result.activeChecked)} mapped to active declarations).`,
  );
}
