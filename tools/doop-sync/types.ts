import fs from "node:fs";
import {
  CUSTOM_PROP_RE,
  assertNoControlChars,
  assertSafeCanvasId,
  assertSafeJsonObject,
  assertSafeRelativePath,
  assertSafeRevision,
  type JsonValue,
} from "./security.ts";

export type TokenMode = "light" | "dark";
export type DeclSource = "light-base" | "light-selector" | "dark-media" | "dark-selector";
export type ComponentStatus = "synced" | "draft" | "legacy_v1" | "unlinked";

export type ManifestComponent = {
  plugin: string;
  doopComponentId: string | null;
  approvedRevision: string | null;
  sourcePath: string;
  status: ComponentStatus;
};

export type DoopManifest = {
  schemaVersion: number;
  canvasId: string;
  components: ManifestComponent[];
};

export type SnapshotToken = {
  name: string;
  light?: string | undefined;
  dark?: string | undefined;
  value?: string | undefined;
};

export type SnapshotComponent = {
  id: string;
  name: string;
  description?: string | null | undefined;
  sourcePath?: string | null | undefined;
  revision?: string | number | null | undefined;
};

export type DoopSnapshot = {
  canvasId: string;
  revision?: string | number | null | undefined;
  tokens: SnapshotToken[];
  components: SnapshotComponent[];
};

export type LoadSnapshotOptions = {
  requireTokens: boolean;
  requireComponents: boolean;
};

const VALID_STATUSES = new Set<string>(["synced", "draft", "legacy_v1", "unlinked"]);

function asString(value: JsonValue | undefined, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Expected non-empty string for ${label}`);
  }
  return assertNoControlChars(value, label);
}

function asOptionalString(value: JsonValue | undefined, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`Expected string for ${label}`);
  return value;
}

function asNullableString(value: JsonValue | undefined, label: string, allowWhitespace = false): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`Expected string or null for ${label}`);
  return assertNoControlChars(value, label, allowWhitespace);
}

function asArray(value: JsonValue | undefined, label: string): readonly (JsonValue | undefined)[] {
  if (!Array.isArray(value)) throw new Error(`Expected array for ${label}`);
  return value as readonly (JsonValue | undefined)[];
}

function parseManifestComponent(raw: JsonValue | undefined, index: number): ManifestComponent {
  const label = `manifest.components[${String(index)}]`;
  const obj = assertSafeJsonObject(raw, label);
  const status = asString(obj.status, `${label}.status`);
  if (!VALID_STATUSES.has(status)) throw new Error(`Invalid status "${status}" in ${label}`);
  const sourcePath = assertSafeRelativePath(asString(obj.sourcePath, `${label}.sourcePath`), `${label}.sourcePath`);
  return {
    plugin: asString(obj.plugin, `${label}.plugin`),
    doopComponentId: asNullableString(obj.doopComponentId, `${label}.doopComponentId`),
    approvedRevision: asNullableString(obj.approvedRevision, `${label}.approvedRevision`),
    sourcePath,
    status: status as ComponentStatus,
  };
}

function parseSnapshotToken(raw: JsonValue | undefined, index: number): SnapshotToken {
  const label = `snapshot.tokens[${String(index)}]`;
  const obj = assertSafeJsonObject(raw, label);
  const rawName = asString(obj.name, `${label}.name`).trim();
  const name = rawName.startsWith("--") ? rawName : `--${rawName}`;
  if (!CUSTOM_PROP_RE.test(name)) throw new Error(`Invalid token name "${name}" in ${label}`);
  const light = asOptionalString(obj.light, `${label}.light`);
  const dark = asOptionalString(obj.dark, `${label}.dark`);
  const value = asOptionalString(obj.value, `${label}.value`);
  if (light === undefined && dark === undefined && value === undefined) {
    throw new Error(`Token "${name}" in ${label} must define light, dark, or value`);
  }
  return { name, light, dark, value };
}

function parseSnapshotComponent(raw: JsonValue | undefined, index: number): SnapshotComponent {
  const label = `snapshot.components[${String(index)}]`;
  const obj = assertSafeJsonObject(raw, label);
  const rawPath = asNullableString(obj.sourcePath, `${label}.sourcePath`);
  const sourcePath = rawPath === null ? null : assertSafeRelativePath(rawPath, `${label}.sourcePath`);
  return {
    id: asString(obj.id, `${label}.id`),
    name: asString(obj.name, `${label}.name`),
    description: asNullableString(obj.description, `${label}.description`, true),
    sourcePath,
    revision: assertSafeRevision(obj.revision, `${label}.revision`),
  };
}

function readRequiredArray(
  value: JsonValue | undefined,
  required: boolean,
  label: string,
): readonly (JsonValue | undefined)[] {
  if (value === undefined) {
    if (required) throw new Error(`Missing required array for ${label}`);
    return [];
  }
  return asArray(value, label);
}

export function assertCanvasId(snapshot: DoopSnapshot, expectedCanvasId: string): void {
  const safeActual = assertSafeCanvasId(snapshot.canvasId);
  const safeExpected = assertSafeCanvasId(expectedCanvasId);
  if (safeActual !== safeExpected) {
    throw new Error(`Snapshot canvasId "${safeActual}" does not match manifest canvasId "${safeExpected}"`);
  }
}

export function loadManifest(filePath: string): DoopManifest {
  const raw = assertSafeJsonObject(JSON.parse(fs.readFileSync(filePath, "utf8")) as JsonValue, "manifest");
  const version = typeof raw.schemaVersion === "number" ? raw.schemaVersion : NaN;
  if (version !== 1) throw new Error(`Unsupported manifest schemaVersion: ${JSON.stringify(raw.schemaVersion)}`);
  return {
    schemaVersion: version,
    canvasId: assertSafeCanvasId(asString(raw.canvasId, "manifest.canvasId")),
    components: asArray(raw.components, "manifest.components").map(parseManifestComponent),
  };
}

export function loadSnapshot(filePath: string, opts: LoadSnapshotOptions): DoopSnapshot {
  const raw = assertSafeJsonObject(JSON.parse(fs.readFileSync(filePath, "utf8")) as JsonValue, "snapshot");
  const tokens = readRequiredArray(raw.tokens, opts.requireTokens, "snapshot.tokens");
  const components = readRequiredArray(raw.components, opts.requireComponents, "snapshot.components");
  return {
    canvasId: assertSafeCanvasId(asString(raw.canvasId, "snapshot.canvasId")),
    revision: assertSafeRevision(raw.revision, "snapshot.revision"),
    tokens: tokens.map(parseSnapshotToken),
    components: components.map(parseSnapshotComponent),
  };
}
