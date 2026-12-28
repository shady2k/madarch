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
  if (!new RegExp(`prefix:\\s*"${entry.targetId}"`).test(source)) {
    errors.push(
      `${entry.legacyId}: activeDeclaration ${entry.activeDeclaration} does not declare prefix "${entry.targetId}"`,
    );
  }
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
