import { objectLayoutSchema } from "@madarch/contract-object";
import type { LayoutNode } from "@madarch/contract-object";
import type { UiLayout, UiObjectSchema } from "./object.ts";

export type LayoutError = "invalid-shape" | "duplicate" | "invalid-regions" | "unavailable";
type Result = Readonly<{ ok: true; layout: UiLayout } | { ok: false; reason: LayoutError }>;
// The host supplies only extensions whose nested components are available to the type and caller.
type Available = ReadonlyMap<string, true>;
const mark = (seen: Set<string>, key: string) => !seen.has(key) && Boolean(seen.add(key));
const claim = (seen: Set<string>, key: string, allowed: boolean): LayoutError | undefined =>
  !allowed ? "unavailable" : mark(seen, key) ? undefined : "duplicate";
const allowsField = (rules: UiObjectSchema["fieldRules"], field: string, format: string) =>
  Object.hasOwn(rules, field) && rules[field]?.format === format;
export function validateLayout(raw: unknown, schema: Pick<UiObjectSchema, "fieldRules">, available: Available): Result {
  let layout: UiLayout;
  try {
    layout = objectLayoutSchema.parse(raw);
  } catch {
    return { ok: false, reason: "invalid-shape" };
  }
  const [ids, regions, fields, extensions] = [
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
    new Set<string>(),
  ];
  const visit = (node: LayoutNode): LayoutError | undefined => {
    if (!mark(ids, node.instanceId)) return "duplicate";
    switch (node.kind) {
      case "region":
        return mark(regions, node.region) ? undefined : "duplicate";
      case "group":
        return node.children.map(visit).find((e) => e !== undefined);
      case "extension":
        return claim(extensions, node.extensionId, available.has(node.extensionId));
      case "field":
        return claim(fields, node.field, allowsField(schema.fieldRules, node.field, node.format));
    }
  };
  const reason = visit(layout.root) ?? (regions.size === 4 ? undefined : "invalid-regions");
  return reason ? { ok: false, reason } : { ok: true, layout };
}

export function selectLayout(
  raw: unknown,
  fields: Pick<UiObjectSchema, "fieldRules">,
  available: Available,
): UiLayout | undefined {
  const result = raw === undefined ? undefined : validateLayout(raw, fields, available);
  return result?.ok ? result.layout : undefined;
}
