import type { UiContribution, UiObjectExtension } from "@madarch/contract-ui";
import type { ComponentRegistry } from "./react-registry.tsx";
import type { BrowserContribution } from "./browser-contribution.ts";

type Extension = Extract<UiContribution, { slot: "object-extension" }>;
export interface SlotUpdate {
  readonly changed: readonly BrowserContribution[];
  readonly removed: readonly { readonly slot: UiContribution["slot"]; readonly id: string }[];
}
interface Slots {
  readonly declarations: Map<string, Extension>;
  readonly pages: { delete(id: string): boolean };
  readonly renderers: { delete(id: string): boolean };
  readonly registry: ComponentRegistry;
}
const text = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const rank = (value: unknown): boolean => value === undefined || Number.isInteger(value);

function validNode(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const node = Object(value) as Record<string, unknown>;
  return text(node.componentId) && text(node.instanceId);
}

function validDeclaration(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const e = Object(value) as Partial<Record<keyof UiObjectExtension, unknown>>;
  return (
    text(e.entityKind) &&
    text(e.label) &&
    validKind(e) &&
    validNode(e.node) &&
    Array.isArray(e.requiresAll) &&
    e.requiresAll.every(text)
  );
}

function validKind(e: Record<string, unknown>): boolean {
  return (
    ["tab", "action", "block"].includes(String(e.kind)) &&
    rank(e.order) &&
    (e.kind !== "tab" || rank(e.defaultPriority))
  );
}

export function validExtension(item: BrowserContribution): item is Extension {
  return (
    item.slot === "object-extension" &&
    text(item.extensionId) &&
    item.extensionId.includes(":") &&
    validDeclaration(item.extension)
  );
}

function removeSlot(s: Slots, { slot, id }: SlotUpdate["removed"][number]): boolean {
  if (slot === "component") {
    if (!s.registry.get(id)) return false;
    s.registry.set(id);
    return true;
  }
  if (slot === "page") return s.pages.delete(id);
  if (slot === "object-extension") return s.declarations.delete(id);
  if (slot !== "renderer") return false;
  return id
    .split(",")
    .map((format) => s.renderers.delete(format))
    .some(Boolean);
}

export function applySlotUpdate(update: SlotUpdate, s: Slots, apply: (item: BrowserContribution) => boolean) {
  let changed = update.removed.map((item) => removeSlot(s, item)).some(Boolean);
  for (const item of update.changed) {
    if (item.slot === "object-extension") {
      const { extensionId } = item;
      if (validExtension(item)) {
        s.declarations.set(item.extensionId, item);
        changed = true;
      } else changed = s.declarations.delete(extensionId) || changed;
    } else changed = apply(item) || changed;
  }
  return changed;
}
