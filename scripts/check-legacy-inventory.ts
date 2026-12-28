import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

export const PINNED_LEGACY_SOURCE_REF = "d5ee731e790324101f395715d9b68c715ae868cb";
export const PINNED_LEGACY_SOURCE_GLOB = "catalog/**/*.yaml";
export const PINNED_LEGACY_EXCLUDED_PATHS: readonly string[] = ["catalog/catalog.yaml", "catalog/templates/**"];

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

interface DeclarationInfo {
  readonly prefix: string | null;
  readonly catalogId: string | null;
  readonly fields: ReadonlySet<string>;
}

function unwrapObjectFreeze(node: ts.Expression): ts.Expression | null {
  if (!ts.isCallExpression(node) || node.arguments.length !== 1) return null;
  if (!ts.isPropertyAccessExpression(node.expression)) return null;
  if (!ts.isIdentifier(node.expression.expression) || node.expression.expression.text !== "Object") return null;
  return node.expression.name.text === "freeze" ? (node.arguments[0] ?? null) : null;
}

function unwrapExpression(node: ts.Expression): ts.Expression {
  let current = node;
  for (;;) {
    if (ts.isAsExpression(current) || ts.isSatisfiesExpression(current) || ts.isParenthesizedExpression(current)) {
      current = current.expression;
      continue;
    }
    const frozen = unwrapObjectFreeze(current);
    if (!frozen) return current;
    current = frozen;
  }
}

function getPropertyName(name: ts.PropertyName): string | null {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  return null;
}

function getStringLiteral(node: ts.Expression): string | null {
  const unwrapped = unwrapExpression(node);
  if (ts.isStringLiteral(unwrapped) || ts.isNoSubstitutionTemplateLiteral(unwrapped)) {
    return unwrapped.text;
  }
  return null;
}

function collectStringArrayElements(node: ts.ArrayLiteralExpression): Set<string> {
  const result = new Set<string>();
  for (const el of node.elements) {
    const val = getStringLiteral(el);
    if (val !== null) result.add(val);
  }
  return result;
}

function collectTopLevelConstArrays(sourceFile: ts.SourceFile): Map<string, ReadonlySet<string>> {
  const arrays = new Map<string, ReadonlySet<string>>();
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (!ts.isIdentifier(decl.name) || !decl.initializer) continue;
      const init = unwrapExpression(decl.initializer);
      if (ts.isArrayLiteralExpression(init)) {
        arrays.set(decl.name.text, collectStringArrayElements(init));
      }
    }
  }
  return arrays;
}

function collectObjectFieldKeys(obj: ts.ObjectLiteralExpression): Set<string> {
  const fields = new Set<string>();
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop) && !ts.isShorthandPropertyAssignment(prop)) continue;
    const key = getPropertyName(prop.name);
    if (key !== null) fields.add(key);
  }
  return fields;
}

function extractFieldsFromInitializer(
  init: ts.Expression,
  constArrays: ReadonlyMap<string, ReadonlySet<string>>,
): Set<string> {
  const unwrapped = unwrapExpression(init);
  if (ts.isObjectLiteralExpression(unwrapped)) return collectObjectFieldKeys(unwrapped);
  if (ts.isArrayLiteralExpression(unwrapped)) return collectStringArrayElements(unwrapped);
  if (ts.isIdentifier(unwrapped)) return new Set(constArrays.get(unwrapped.text) ?? []);
  return new Set();
}

function readObjectDeclaration(
  obj: ts.ObjectLiteralExpression,
  constArrays: ReadonlyMap<string, ReadonlySet<string>>,
): DeclarationInfo {
  let prefix: string | null = null;
  let catalogId: string | null = null;
  let fields = new Set<string>();
  for (const prop of obj.properties) {
    if (!ts.isPropertyAssignment(prop)) continue;
    const key = getPropertyName(prop.name);
    if (key === "prefix") prefix = getStringLiteral(prop.initializer);
    else if (key === "catalogId") catalogId = getStringLiteral(prop.initializer);
    else if (key === "fields") fields = extractFieldsFromInitializer(prop.initializer, constArrays);
  }
  return { prefix, catalogId, fields };
}

function isExportedVariable(stmt: ts.VariableStatement): boolean {
  return Boolean(stmt.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword));
}

function readExportedDeclaration(
  decl: ts.VariableDeclaration,
  constArrays: ReadonlyMap<string, ReadonlySet<string>>,
): { name: string; info: DeclarationInfo } | null {
  if (!ts.isIdentifier(decl.name) || !decl.initializer) return null;
  const init = unwrapExpression(decl.initializer);
  if (!ts.isObjectLiteralExpression(init)) return null;
  const info = readObjectDeclaration(init, constArrays);
  return info.prefix === null ? null : { name: decl.name.text, info };
}

function isPrimaryDeclaration(name: string): boolean {
  return name === "schema" || name.endsWith("_TYPE_RULE");
}

export function parseDeclarationInfo(source: string, fileName: string): DeclarationInfo | null {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const constArrays = collectTopLevelConstArrays(sourceFile);
  const candidates = sourceFile.statements
    .filter((stmt): stmt is ts.VariableStatement => ts.isVariableStatement(stmt) && isExportedVariable(stmt))
    .flatMap((stmt) => stmt.declarationList.declarations)
    .map((decl) => readExportedDeclaration(decl, constArrays))
    .filter((item): item is { name: string; info: DeclarationInfo } => item !== null);
  return candidates.find((c) => isPrimaryDeclaration(c.name))?.info ?? candidates[0]?.info ?? null;
}

function readDeclarationCached(absPath: string, cache: Map<string, DeclarationInfo | null>): DeclarationInfo | null {
  if (cache.has(absPath)) return cache.get(absPath) ?? null;
  const info = parseDeclarationInfo(fs.readFileSync(absPath, "utf8"), absPath);
  cache.set(absPath, info);
  return info;
}

function checkAttributeFields(entry: InventoryEntry, decl: DeclarationInfo, errors: string[]): void {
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
    if (!decl.fields.has(field)) {
      errors.push(
        `${entry.legacyId}: activeDeclaration ${entry.activeDeclaration ?? ""} does not declare field "${field}"`,
      );
    }
  }
}

function checkMigratedEntrySources(entry: InventoryEntry, errors: string[]): void {
  if (entry.sources.length === 0 || entry.sources.some((s) => typeof s !== "string" || !s.trim())) {
    errors.push(`${entry.legacyId}: migrated entry must carry non-empty sources`);
  }
}

function findTopLevelConstInitializer(filePath: string, constName: string): ts.Expression | null {
  const sourceFile = ts.createSourceFile(
    filePath,
    fs.readFileSync(filePath, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  for (const stmt of sourceFile.statements) {
    if (!ts.isVariableStatement(stmt)) continue;
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name) && decl.name.text === constName && decl.initializer) {
        return unwrapExpression(decl.initializer);
      }
    }
  }
  return null;
}

function readObjectConstKeys(filePath: string, constName: string): Set<string> | null {
  const init = findTopLevelConstInitializer(filePath, constName);
  return init && ts.isObjectLiteralExpression(init) ? collectObjectFieldKeys(init) : null;
}

function readTupleElementKey(el: ts.Expression): string | null {
  const tuple = unwrapExpression(el);
  if (!ts.isArrayLiteralExpression(tuple) || tuple.elements.length === 0) return null;
  const first = tuple.elements[0];
  return first ? getStringLiteral(first) : null;
}

function readTupleFirstKeys(filePath: string, constName: string): Set<string> | null {
  const init = findTopLevelConstInitializer(filePath, constName);
  if (!init || !ts.isArrayLiteralExpression(init)) return null;
  const keys = new Set<string>();
  for (const el of init.elements) {
    const key = readTupleElementKey(el);
    if (key !== null) keys.add(key);
  }
  return keys;
}

export function readRegisteredEntityIds(root: string, errors: string[]): ReadonlySet<string> {
  const ids = new Set<string>();
  const entitiesFile = path.join(root, "apps/madarch/src/entities.ts");
  if (!fs.existsSync(entitiesFile)) {
    errors.push(`Entity registry not found: apps/madarch/src/entities.ts`);
  } else {
    const registryKeys = readObjectConstKeys(entitiesFile, "ENTITY_REGISTRY");
    if (!registryKeys) errors.push(`Could not parse ENTITY_REGISTRY in apps/madarch/src/entities.ts`);
    else for (const key of registryKeys) ids.add(key);
  }
  const codeEntitiesFile = path.join(root, "apps/madarch/src/code-entities.ts");
  if (!fs.existsSync(codeEntitiesFile)) {
    errors.push(`Code entity registry not found: apps/madarch/src/code-entities.ts`);
  } else {
    const codeKeys = readTupleFirstKeys(codeEntitiesFile, "codeEntities");
    if (!codeKeys) errors.push(`Could not parse codeEntities in apps/madarch/src/code-entities.ts`);
    else for (const key of codeKeys) ids.add(key);
  }
  return ids;
}

function checkMigratedEntry(
  root: string,
  entry: InventoryEntry,
  registeredIds: ReadonlySet<string>,
  declCache: Map<string, DeclarationInfo | null>,
  errors: string[],
): void {
  if (!entry.targetId || !entry.activeDeclaration) {
    errors.push(`${entry.legacyId}: decision "${entry.decision}" requires targetId and activeDeclaration`);
    return;
  }
  if (!registeredIds.has(entry.targetId)) {
    errors.push(
      `${entry.legacyId}: targetId "${entry.targetId}" (${entry.activeDeclaration}) is not registered in apps/madarch/src/entities.ts`,
    );
    return;
  }
  const absPath = path.join(root, entry.activeDeclaration);
  if (!fs.existsSync(absPath)) {
    errors.push(`${entry.legacyId}: activeDeclaration not found on disk: ${entry.activeDeclaration}`);
    return;
  }
  const decl = readDeclarationCached(absPath, declCache);
  if (decl?.prefix !== entry.targetId) {
    errors.push(
      `${entry.legacyId}: activeDeclaration ${entry.activeDeclaration} does not declare prefix "${entry.targetId}"`,
    );
    return;
  }
  if (entry.decision === "attribute") checkAttributeFields(entry, decl, errors);
  checkMigratedEntrySources(entry, errors);
}

function validateActiveEntryMatch(entry: InventoryEntry, rel: string, decl: DeclarationInfo, errors: string[]): void {
  const prefix = decl.prefix ?? "";
  const catalogId = decl.catalogId ?? "";
  if (entry.decision === "defer") {
    errors.push(
      `${entry.legacyId}: marked "defer" in manifest, but active declaration ${rel} already registers prefix "${prefix}" with catalogId "${catalogId}"`,
    );
    return;
  }
  if (entry.targetId !== prefix || entry.activeDeclaration !== rel) {
    errors.push(
      `${entry.legacyId}: manifest maps to ${entry.targetId ?? "null"} (${entry.activeDeclaration ?? "null"}), but active declaration ${rel} registers prefix "${prefix}" with catalogId "${catalogId}"`,
    );
  }
}

function checkActiveDeclarationMapping(
  root: string,
  rel: string,
  registeredIds: ReadonlySet<string>,
  entriesByLegacyId: ReadonlyMap<string, InventoryEntry>,
  declCache: Map<string, DeclarationInfo | null>,
  errors: string[],
): void {
  const absPath = path.join(root, rel);
  if (!fs.existsSync(absPath)) return;
  const decl = readDeclarationCached(absPath, declCache);
  if (!decl?.catalogId || !decl.prefix || !registeredIds.has(decl.prefix)) return;
  const entry = entriesByLegacyId.get(decl.catalogId);
  if (entry) validateActiveEntryMatch(entry, rel, decl, errors);
}

function checkActiveCatalogIds(
  root: string,
  registeredIds: ReadonlySet<string>,
  entriesByLegacyId: ReadonlyMap<string, InventoryEntry>,
  declCache: Map<string, DeclarationInfo | null>,
  errors: string[],
): void {
  const entitiesDir = path.join(root, "plugins/entity");
  if (!fs.existsSync(entitiesDir)) return;
  for (const dir of fs.readdirSync(entitiesDir).sort()) {
    checkActiveDeclarationMapping(
      root,
      `plugins/entity/${dir}/src/schema.ts`,
      registeredIds,
      entriesByLegacyId,
      declCache,
      errors,
    );
    checkActiveDeclarationMapping(
      root,
      `plugins/entity/${dir}/src/spec.ts`,
      registeredIds,
      entriesByLegacyId,
      declCache,
      errors,
    );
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

function checkPinnedSnapshotMetadata(manifest: LegacyInventoryManifest, errors: string[]): void {
  if (manifest.sourceRef !== PINNED_LEGACY_SOURCE_REF) {
    errors.push(`sourceRef "${manifest.sourceRef}" does not match pinned commit "${PINNED_LEGACY_SOURCE_REF}"`);
  }
  if (manifest.sourceGlob !== PINNED_LEGACY_SOURCE_GLOB) {
    errors.push(`sourceGlob "${manifest.sourceGlob}" does not match pinned glob "${PINNED_LEGACY_SOURCE_GLOB}"`);
  }
  const actualExcluded = [...manifest.excludedPaths].sort();
  const pinnedExcluded = [...PINNED_LEGACY_EXCLUDED_PATHS].sort();
  if (JSON.stringify(actualExcluded) !== JSON.stringify(pinnedExcluded)) {
    errors.push(
      `excludedPaths [${actualExcluded.join(", ")}] does not match pinned exclusions [${pinnedExcluded.join(", ")}]`,
    );
  }
}

function checkAgainstSnapshot(root: string, manifest: LegacyInventoryManifest, errors: string[]): void {
  let docs: ReadonlyMap<string, Record<string, unknown>>;
  try {
    docs = readGitSnapshot(root, PINNED_LEGACY_SOURCE_REF, PINNED_LEGACY_EXCLUDED_PATHS);
  } catch (error) {
    errors.push(
      `Failed to read pinned snapshot "${PINNED_LEGACY_SOURCE_REF}": ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  if (manifest.entries.length !== docs.size) {
    errors.push(
      `Snapshot "${PINNED_LEGACY_SOURCE_REF}" contains ${String(docs.size)} YAML entries, manifest has ${String(manifest.entries.length)}`,
    );
  }
  const seen = new Set<string>();
  for (const entry of manifest.entries) {
    seen.add(entry.legacyPath);
    checkSnapshotEntry(entry, docs, PINNED_LEGACY_SOURCE_REF, errors);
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
  checkPinnedSnapshotMetadata(manifest, errors);
  if (manifest.totalEntries !== manifest.entries.length) {
    errors.push(
      `totalEntries (${String(manifest.totalEntries)}) !== entries.length (${String(manifest.entries.length)})`,
    );
  }
  const registeredIds = readRegisteredEntityIds(root, errors);
  const seenIds = new Set<string>();
  const seenPaths = new Set<string>();
  const entriesByLegacyId = new Map<string, InventoryEntry>();
  const declCache = new Map<string, DeclarationInfo | null>();
  let activeChecked = 0;
  for (const entry of manifest.entries) {
    checkEntryIdentity(entry, seenIds, seenPaths, errors);
    checkEntryMetadata(entry, errors);
    if (!entriesByLegacyId.has(entry.legacyId)) entriesByLegacyId.set(entry.legacyId, entry);
    if (entry.decision === "defer") checkDeferredEntry(entry, errors);
    else {
      activeChecked += 1;
      checkMigratedEntry(root, entry, registeredIds, declCache, errors);
    }
  }
  checkActiveCatalogIds(root, registeredIds, entriesByLegacyId, declCache, errors);
  checkAgainstSnapshot(root, manifest, errors);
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
