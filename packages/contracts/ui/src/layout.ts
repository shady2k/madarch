import type { LayoutNode, Region } from "@madarch/contract-object";
import type { UiLayout, UiObjectSchema } from "./object.ts";

const MAX_LAYOUT_NODES = 128;
const MAX_LAYOUT_DEPTH = 16;
const REGIONS = new Set<Region>(["title", "properties", "body", "relations"]);
const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const LAYOUT_KEYS = new Set(["version", "mode", "root"]);
const REGION_KEYS = new Set(["kind", "instanceId", "region"]);
const GROUP_KEYS = new Set(["kind", "instanceId", "axis", "children"]);
const FIELD_KEYS = new Set(["kind", "instanceId", "field", "format"]);
const EXT_KEYS = new Set(["kind", "instanceId", "extensionId"]);

interface LayoutError {
  readonly code: string;
  readonly detail?: string;
}

export interface LayoutAvailable {
  readonly formats: ReadonlySet<string>;
  readonly extensions: ReadonlySet<string>;
}

type LayoutValidationResult =
  | { readonly ok: true; readonly layout: UiLayout }
  | { readonly ok: false; readonly reason: LayoutError };

type LayoutSelection =
  | { readonly kind: "custom"; readonly layout: UiLayout }
  | { readonly kind: "base"; readonly reason?: LayoutError };

interface WalkState {
  readonly schema: UiObjectSchema;
  readonly available: LayoutAvailable;
  readonly instances: Set<string>;
  readonly regions: Set<Region>;
  readonly fields: Set<string>;
  readonly extensions: Set<string>;
  readonly active: WeakSet<object>;
  count: number;
}

type LayoutValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly LayoutValue[]
  | { readonly [key: string]: LayoutValue };
type LayoutRecord = Readonly<Record<string, LayoutValue>>;
const detailText = (v: LayoutValue): string =>
  typeof v === "object" && v !== null ? Object.prototype.toString.call(v) : String(v);

function isPlain(value: LayoutValue): value is LayoutRecord {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

function checkKeys(obj: LayoutRecord, allowed: ReadonlySet<string>): LayoutError | undefined {
  for (const key of Object.keys(obj)) {
    if (UNSAFE_KEYS.has(key) || !allowed.has(key)) return { code: "unknown-key", detail: key };
  }
  return undefined;
}

const fail = (code: string, detail?: string): { readonly ok: false; readonly reason: LayoutError } => ({
  ok: false,
  reason: detail ? { code, detail } : { code },
});

function validateRegion(obj: LayoutRecord, id: string, st: WalkState): LayoutError | undefined {
  const err = checkKeys(obj, REGION_KEYS);
  if (err) return err;
  const region = obj.region;
  if (typeof region !== "string" || !REGIONS.has(region as Region)) return { code: "invalid-node", detail: id };
  if (st.regions.has(region as Region)) return { code: "duplicate-region", detail: region };
  st.regions.add(region as Region);
  return undefined;
}

function validFieldFormat(field: string, format: LayoutValue, st: WalkState): boolean {
  if (typeof format !== "string" || !format.trim() || !st.available.formats.has(format)) return false;
  const declared = st.schema.fieldRules[field]?.format;
  return !declared || declared === format;
}

function validateField(obj: LayoutRecord, st: WalkState): LayoutError | undefined {
  const err = checkKeys(obj, FIELD_KEYS);
  if (err) return err;
  const field = obj.field;
  if (typeof field !== "string" || !Object.hasOwn(st.schema.fieldRules, field)) {
    return { code: "unknown-field", detail: detailText(field) };
  }
  if (st.fields.has(field)) return { code: "duplicate-field", detail: field };
  if (!validFieldFormat(field, obj.format, st)) return { code: "incompatible-format", detail: detailText(obj.format) };
  st.fields.add(field);
  return undefined;
}

function validateExtension(obj: LayoutRecord, st: WalkState): LayoutError | undefined {
  const err = checkKeys(obj, EXT_KEYS);
  if (err) return err;
  const extId = obj.extensionId;
  if (typeof extId !== "string" || !st.available.extensions.has(extId)) {
    return { code: "unavailable-extension", detail: detailText(extId) };
  }
  if (st.extensions.has(extId)) return { code: "duplicate-extension", detail: extId };
  st.extensions.add(extId);
  return undefined;
}

function validateGroup(obj: LayoutRecord, depth: number, st: WalkState): LayoutError | undefined {
  const err = checkKeys(obj, GROUP_KEYS);
  if (err) return err;
  if (obj.axis !== "row" && obj.axis !== "column") return { code: "invalid-node", detail: "axis" };
  if (!Array.isArray(obj.children) || obj.children.length === 0) return { code: "empty-group" };
  for (const child of obj.children as readonly LayoutValue[]) {
    const childErr = walkNode(child, depth + 1, st);
    if (childErr) return childErr;
  }
  return undefined;
}

function walkNode(raw: LayoutValue, depth: number, st: WalkState): LayoutError | undefined {
  if (depth > MAX_LAYOUT_DEPTH) return { code: "depth-limit" };
  if (!isPlain(raw)) return { code: "invalid-node" };
  if (st.active.has(raw)) return { code: "cycle" };
  st.count += 1;
  if (st.count > MAX_LAYOUT_NODES) return { code: "node-limit" };
  const id = raw.instanceId;
  if (typeof id !== "string" || !id.trim()) return { code: "invalid-node", detail: "instanceId" };
  if (st.instances.has(id)) return { code: "duplicate-instance", detail: id };
  st.instances.add(id);
  st.active.add(raw);
  const err = dispatchNode(raw, id, depth, st);
  st.active.delete(raw);
  return err;
}

function dispatchNode(raw: LayoutRecord, id: string, depth: number, st: WalkState): LayoutError | undefined {
  if (raw.kind === "region") return validateRegion(raw, id, st);
  if (raw.kind === "field") return validateField(raw, st);
  if (raw.kind === "extension") return validateExtension(raw, st);
  if (raw.kind === "group") return validateGroup(raw, depth, st);
  return { code: "invalid-node", detail: detailText(raw.kind) };
}

function layoutHeaderError(raw: LayoutRecord): LayoutError | undefined {
  const keyError = checkKeys(raw, LAYOUT_KEYS);
  if (keyError) return keyError;
  if (raw.version !== "1.0.0") return { code: "invalid-version", detail: detailText(raw.version) };
  const mode = raw.mode;
  return mode === undefined || mode === "list" || mode === "card" ? undefined : { code: "invalid-mode" };
}

function validateRegions(regions: ReadonlySet<Region>, mode: UiLayout["mode"]): LayoutError | undefined {
  for (const region of REGIONS) {
    const required = mode !== "list" || region === "title" || region === "body";
    if (required && !regions.has(region)) return { code: "missing-region", detail: region };
    if (!required && regions.has(region)) return { code: "unexpected-region", detail: region };
  }
  return undefined;
}

export function validateLayout(
  raw: unknown,
  schema: UiObjectSchema,
  available: LayoutAvailable,
): LayoutValidationResult {
  const candidate = raw as LayoutValue;
  if (!isPlain(candidate)) return fail("invalid-layout");
  const error = layoutHeaderError(candidate);
  if (error) return { ok: false, reason: error };
  const mode = candidate.mode as UiLayout["mode"];
  const st: WalkState = {
    schema,
    available,
    instances: new Set(),
    regions: new Set(),
    fields: new Set(),
    extensions: new Set(),
    active: new WeakSet(),
    count: 0,
  };
  const err = walkNode(candidate.root, 0, st);
  if (err) return { ok: false, reason: err };
  const regionError = validateRegions(st.regions, mode);
  if (regionError) return { ok: false, reason: regionError };
  return { ok: true, layout: { version: "1.0.0", ...(mode ? { mode } : {}), root: candidate.root as LayoutNode } };
}

export function selectLayout(schema: UiObjectSchema, available: LayoutAvailable): LayoutSelection {
  if (schema.layout === undefined) return { kind: "base" };
  const result = validateLayout(schema.layout, schema, available);
  return result.ok ? { kind: "custom", layout: result.layout } : { kind: "base", reason: result.reason };
}
