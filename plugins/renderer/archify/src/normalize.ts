// Mirrors vendor/archify/renderers/shared/utils.mjs textUnits() and
// render-architecture.mjs overflow checks so generated and user-supplied
// architecture documents never fail with component-*-overflow.
const FULLWIDTH_RE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/;
const VARIATION_SELECTOR_FIRST = 0xfe00;
const VARIATION_SELECTOR_LAST = 0xfe0f;
const VARIATION_SELECTOR_EMOJI = 0xfe0f;
const ELLIPSIS = "…";

// Auto-sized architecture components cap at 256px width (minus 8px padding = 248px).
// At 8px legible minimum * 0.6 widthFactor = 4.8px/unit, 248px fits ~51.6 units.
// Keep a safety margin for brand/drilldown corner clearance.
export const AUTO_COMPONENT_MAX_LABEL_UNITS = 46;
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
  if (maxUnits <= 0 || archifyTextUnits(clean) <= maxUnits) return clean;
  const chars = Array.from(clean);
  const end = prefixEndForUnits(chars, Math.max(1, maxUnits - 1));
  return `${trimAtWordBoundary(chars.slice(0, end).join(""))}${ELLIPSIS}`;
}

function explicitComponentWidth(component: Record<string, unknown>): number | undefined {
  const size = component["size"];
  if (!Array.isArray(size) || size.length < 1) return undefined;
  const width: unknown = size[0];
  return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : undefined;
}

function applyFieldLimits(
  next: Record<string, unknown>,
  component: Record<string, unknown>,
  maxMetaUnits: number,
): boolean {
  let changed = false;
  for (const field of ["sublabel", "tag"] as const) {
    const value = component[field];
    if (typeof value !== "string") continue;
    const truncated = truncateArchifyText(value, maxMetaUnits);
    if (truncated === value) continue;
    next[field] = truncated;
    changed = true;
  }
  return changed;
}

function applyLabelLimit(
  next: Record<string, unknown>,
  component: Record<string, unknown>,
  maxLabelUnits: number,
): boolean {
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

function normalizeComponent(raw: unknown): unknown {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return raw;
  const component = raw as Record<string, unknown>;
  const width = explicitComponentWidth(component);
  const maxLabelUnits =
    width !== undefined ? Math.max(4, Math.floor((width + 8) / 6.6)) : AUTO_COMPONENT_MAX_LABEL_UNITS;
  const maxMetaUnits =
    width !== undefined ? Math.max(4, Math.floor((width - 8) / 3.6)) : AUTO_COMPONENT_MAX_SUBLABEL_UNITS;
  const next: Record<string, unknown> = { ...component };
  const metaChanged = applyFieldLimits(next, component, maxMetaUnits);
  const labelChanged = applyLabelLimit(next, component, maxLabelUnits);
  return metaChanged || labelChanged ? next : raw;
}

export function normalizeArchifyDocument(document: Record<string, unknown>): Record<string, unknown> {
  if (document["diagram_type"] !== "architecture") return document;
  const components = document["components"];
  if (!Array.isArray(components)) return document;
  const normalized = components.map((component) => normalizeComponent(component));
  if (normalized.every((component, index) => component === components[index])) return document;
  return { ...document, components: normalized };
}
