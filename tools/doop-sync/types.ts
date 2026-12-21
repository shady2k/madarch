import fs from "node:fs";

export type TokenMode = "light" | "dark";
export type DarkSource = "media" | "selector";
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
  canvasId?: string | undefined;
  revision?: string | number | null | undefined;
  tokens: SnapshotToken[];
  components: SnapshotComponent[];
};

const VALID_STATUSES = new Set<string>(["synced", "draft", "legacy_v1", "unlinked"]);

function asObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`Invalid JSON object for ${label}`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Expected non-empty string for ${label}`);
  }
  return value;
}

function asOptionalString(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") throw new Error(`Expected string for ${label}`);
  return value;
}

function asNullableString(value: unknown, label: string): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new Error(`Expected string or null for ${label}`);
  return value;
}

function asRevision(value: unknown, label: string): string | number | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value === "string" || typeof value === "number") return value;
  throw new Error(`Expected string, number, or null for ${label}`);
}

function parseManifestComponent(raw: unknown, index: number): ManifestComponent {
  const obj = asObject(raw, `manifest.components[${String(index)}]`);
  const status = asString(obj.status, `manifest.components[${String(index)}].status`);
  if (!VALID_STATUSES.has(status)) {
    throw new Error(`Invalid status "${status}" in manifest.components[${String(index)}]`);
  }
  return {
    plugin: asString(obj.plugin, `manifest.components[${String(index)}].plugin`),
    doopComponentId: asNullableString(obj.doopComponentId, `manifest.components[${String(index)}].doopComponentId`),
    approvedRevision: asNullableString(obj.approvedRevision, `manifest.components[${String(index)}].approvedRevision`),
    sourcePath: asString(obj.sourcePath, `manifest.components[${String(index)}].sourcePath`),
    status: status as ComponentStatus,
  };
}

function parseSnapshotToken(raw: unknown, index: number): SnapshotToken {
  const obj = asObject(raw, `snapshot.tokens[${String(index)}]`);
  const rawName = asString(obj.name, `snapshot.tokens[${String(index)}].name`).trim();
  const name = rawName.startsWith("--") ? rawName : `--${rawName}`;
  return {
    name,
    light: asOptionalString(obj.light, `snapshot.tokens[${String(index)}].light`),
    dark: asOptionalString(obj.dark, `snapshot.tokens[${String(index)}].dark`),
    value: asOptionalString(obj.value, `snapshot.tokens[${String(index)}].value`),
  };
}

function parseSnapshotComponent(raw: unknown, index: number): SnapshotComponent {
  const obj = asObject(raw, `snapshot.components[${String(index)}]`);
  return {
    id: asString(obj.id, `snapshot.components[${String(index)}].id`),
    name: asString(obj.name, `snapshot.components[${String(index)}].name`),
    description: asNullableString(obj.description, `snapshot.components[${String(index)}].description`),
    sourcePath: asNullableString(obj.sourcePath, `snapshot.components[${String(index)}].sourcePath`),
    revision: asRevision(obj.revision, `snapshot.components[${String(index)}].revision`),
  };
}

function asArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`Expected array for ${label}`);
  return value;
}

export function loadManifest(filePath: string): DoopManifest {
  const raw = asObject(JSON.parse(fs.readFileSync(filePath, "utf8")), "manifest");
  const version = typeof raw.schemaVersion === "number" ? raw.schemaVersion : NaN;
  if (version !== 1) throw new Error(`Unsupported manifest schemaVersion: ${String(raw.schemaVersion)}`);
  return {
    schemaVersion: version,
    canvasId: asString(raw.canvasId, "manifest.canvasId"),
    components: asArray(raw.components, "manifest.components").map(parseManifestComponent),
  };
}

export function loadSnapshot(filePath: string): DoopSnapshot {
  const raw = asObject(JSON.parse(fs.readFileSync(filePath, "utf8")), "snapshot");
  const tokens = raw.tokens === undefined ? [] : asArray(raw.tokens, "snapshot.tokens");
  const components = raw.components === undefined ? [] : asArray(raw.components, "snapshot.components");
  return {
    canvasId: asOptionalString(raw.canvasId, "snapshot.canvasId"),
    revision: asRevision(raw.revision, "snapshot.revision"),
    tokens: tokens.map(parseSnapshotToken),
    components: components.map(parseSnapshotComponent),
  };
}
