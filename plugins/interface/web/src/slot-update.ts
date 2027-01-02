import type { UiContribution } from "@madarch/contract-ui";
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
const rank = (value: unknown): value is number | undefined => value === undefined || Number.isInteger(value);
const isObject = (value: unknown): value is object => value !== null && typeof value === "object";

function validNode(value: object): boolean {
  return "componentId" in value && text(value.componentId) && "instanceId" in value && text(value.instanceId);
}

function validDeclaration(value: object): boolean {
  return hasIdentity(value) && validKind(value) && hasRequirements(value);
}

function hasIdentity(value: object): boolean {
  return "entityKind" in value && text(value.entityKind) && "label" in value && text(value.label);
}

function hasRequirements(value: object): boolean {
  return (
    "node" in value &&
    isObject(value.node) &&
    validNode(value.node) &&
    "requiresAll" in value &&
    Array.isArray(value.requiresAll) &&
    value.requiresAll.every(text)
  );
}

function validKind(e: object): boolean {
  return (
    "kind" in e &&
    ["tab", "action", "block"].includes(String(e.kind)) &&
    (!("order" in e) || rank(e.order)) &&
    (e.kind !== "tab" || !("defaultPriority" in e) || rank(e.defaultPriority))
  );
}

export function validExtension(item: BrowserContribution): item is Extension {
  return (
    item.slot === "object-extension" &&
    text(item.extensionId) &&
    item.extensionId.includes(":") &&
    isObject(item.extension) &&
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
