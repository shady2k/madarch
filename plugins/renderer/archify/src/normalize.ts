import type { JsonValue } from "@madarch/contract-object";
type JsonObject = { readonly [key: string]: JsonValue };
type MutableJsonObject = Record<string, JsonValue>;
// Mirrors vendor/archify/renderers/shared/utils.mjs textUnits(),
// vendor/archify/renderers/shared/brand-marks.mjs brandLabelFitWidth()/brandTopRailProblem(),
// and render-architecture.mjs overflow checks so generated and user-supplied
// architecture documents never fail with component-*-overflow.
const FULLWIDTH_RE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const VARIATION_SELECTOR_FIRST = 0xfe00;
const VARIATION_SELECTOR_LAST = 0xfe0f;
const VARIATION_SELECTOR_EMOJI = 0xfe0f;
const ELLIPSIS = "…";

const DEFAULT_COMPONENT_WIDTH_PX = 120;
const NODE_HORIZONTAL_PADDING_PX = 8;
const BRAND_RESERVE_PX = 48;
const MIN_LABEL_PX_PER_UNIT = 8 * 0.6;
const EXPLICIT_LABEL_PX_PER_UNIT = 6.6;
const MIN_META_PX_PER_UNIT = 6 * 0.6;

// Auto-sized architecture components cap at 256px width (minus 8px padding = 248px).
// At 8px legible minimum * 0.6 widthFactor = 4.8px/unit, 248px fits ~51.6 units.
// With a brand mark, Archify reserves 48px (200px left -> ~41.6 units).
// Keep a safety margin for both cases.
export const AUTO_COMPONENT_MAX_LABEL_UNITS = 46;
export const AUTO_COMPONENT_BRAND_MAX_LABEL_UNITS = 40;
// Sublabel/tag minimum font is 6px * 0.6 = 3.6px/unit -> 248 / 3.6 = 68.8 units.
export const AUTO_COMPONENT_MAX_SUBLABEL_UNITS = 64;
const EXPLANATION_MAX_LENGTH = 1200;

function charUnits(ch: string, next: string | undefined): number {
  const codePoint = ch.codePointAt(0) ?? 0;
  if (codePoint >= VARIATION_SELECTOR_FIRST && codePoint <= VARIATION_SELECTOR_LAST) return 0;
  if (next?.codePointAt(0) === VARIATION_SELECTOR_EMOJI) return 2;
  return FULLWIDTH_RE.test(ch) ? 2 : 1;
}

export function archifyTextUnits(text: string): number {
  const chars = Array.from(text);
  let units = 0;
  for (let i = 0; i < chars.length; i += 1) {
    units += charUnits(chars[i] ?? "", chars[i + 1]);
  }
  return units;
}

export function normalizeArchifyText(raw: string): string {
  return raw
    .replace(/[\r\n\t]+/g, " ")
    .replace(/ {2,}/g, " ")
    .trim();
}

function prefixEndForUnits(chars: readonly string[], maxUnits: number): number {
  let used = 0;
  let end = 0;
  for (let i = 0; i < chars.length; i += 1) {
    const step = charUnits(chars[i] ?? "", chars[i + 1]);
    if (step > 0 && used + step > maxUnits) break;
    used += step;
    end = i + 1;
  }
  return end;
}

function trimAtWordBoundary(head: string): string {
  const minBreak = Math.floor(head.length * 0.7);
  const boundary = Math.max(head.lastIndexOf(" "), head.lastIndexOf("/"), head.lastIndexOf("-"), head.lastIndexOf("_"));
  const candidate = boundary >= minBreak ? head.slice(0, boundary) : head;
  return candidate.replace(/[\s,.;:/\\_-]+$/u, "") || head;
}

export function truncateArchifyText(raw: string, maxUnits: number): string {
  const clean = normalizeArchifyText(raw);
  if (maxUnits <= 0) return "";
  if (archifyTextUnits(clean) <= maxUnits) return clean;
  const chars = Array.from(clean);
  const end = prefixEndForUnits(chars, Math.max(0, maxUnits - 1));
  if (end <= 0) return ELLIPSIS;
  return `${trimAtWordBoundary(chars.slice(0, end).join(""))}${ELLIPSIS}`;
}

function explicitComponentWidth(component: JsonObject): number | undefined {
  const size = component["size"];
  if (!Array.isArray(size) || size.length < 1) return undefined;
  const width = size.at(0) as JsonValue | undefined;
  return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : undefined;
}

function hasComponentBrand(component: JsonObject): boolean {
  const brand = component["brand"];
  if (typeof brand === "string") return brand.trim().length > 0;
  return typeof brand === "object" && brand !== null && !Array.isArray(brand);
}

function isAutoLayout(document: JsonObject): boolean {
  const layout = document["layout"];
  return typeof layout === "object" && layout !== null && (layout as JsonObject)["mode"] === "auto";
}

function labelUnitLimit(width: number | undefined, hasBrand: boolean, autoLayout: boolean): number {
  if (autoLayout && width === undefined) {
    return hasBrand ? AUTO_COMPONENT_BRAND_MAX_LABEL_UNITS : AUTO_COMPONENT_MAX_LABEL_UNITS;
  }
  const effectiveWidth = width ?? DEFAULT_COMPONENT_WIDTH_PX;
  const estimatedLimit = Math.floor((effectiveWidth + NODE_HORIZONTAL_PADDING_PX) / EXPLICIT_LABEL_PX_PER_UNIT);
  if (!hasBrand) return Math.max(1, estimatedLimit);
  const brandRailLimit = Math.floor((effectiveWidth - BRAND_RESERVE_PX) / MIN_LABEL_PX_PER_UNIT);
  return Math.max(1, Math.min(estimatedLimit, brandRailLimit));
}

function metaUnitLimit(width: number | undefined, autoLayout: boolean): number {
  if (autoLayout && width === undefined) return AUTO_COMPONENT_MAX_SUBLABEL_UNITS;
  const effectiveWidth = width ?? DEFAULT_COMPONENT_WIDTH_PX;
  return Math.max(0, Math.floor((effectiveWidth - NODE_HORIZONTAL_PADDING_PX) / MIN_META_PX_PER_UNIT));
}

function applyFieldLimits(next: MutableJsonObject, component: JsonObject, maxMetaUnits: number): boolean {
  let changed = false;
  for (const field of ["sublabel", "tag"] as const) {
    const value = component[field];
    if (typeof value !== "string") continue;
    if (maxMetaUnits <= 0) {
      if (value.length === 0) continue;
      Reflect.deleteProperty(next, field);
      changed = true;
      continue;
    }
    const truncated = truncateArchifyText(value, maxMetaUnits);
    if (truncated === value) continue;
    next[field] = truncated;
    changed = true;
  }
  return changed;
}

function applyLabelLimit(next: MutableJsonObject, component: JsonObject, maxLabelUnits: number): boolean {
  const label = component["label"];
  if (typeof label !== "string") return false;
  const cleanLabel = normalizeArchifyText(label);
  const truncated = truncateArchifyText(cleanLabel, maxLabelUnits);
  if (truncated === label) return false;
  next["label"] = truncated;
  if (truncated !== cleanLabel && typeof component["explanation"] !== "string" && cleanLabel.length > 0) {
    next["explanation"] = cleanLabel.slice(0, EXPLANATION_MAX_LENGTH);
  }
  return true;
}

function normalizeComponent(raw: JsonValue | undefined, autoLayout: boolean): JsonValue | undefined {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const component = raw as JsonObject;
  const width = explicitComponentWidth(component);
  const hasBrand = hasComponentBrand(component);
  const maxLabelUnits = labelUnitLimit(width, hasBrand, autoLayout);
  const maxMetaUnits = metaUnitLimit(width, autoLayout);
  const next: MutableJsonObject = { ...component };
  const metaChanged = applyFieldLimits(next, component, maxMetaUnits);
  const labelChanged = applyLabelLimit(next, component, maxLabelUnits);
  return metaChanged || labelChanged ? next : raw;
}

export function normalizeArchifyDocument(document: JsonObject): JsonObject {
  if (document["diagram_type"] !== "architecture") return document;
  const components = document["components"];
  if (!Array.isArray(components)) return document;
  const autoLayout = isAutoLayout(document);
  const normalized = components.map((component) => normalizeComponent(component as JsonValue, autoLayout));
  if (normalized.every((component, index) => component === components[index])) return document;
  return { ...document, components: normalized.filter((component): component is JsonValue => component !== undefined) };
}
