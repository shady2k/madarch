import type { UiModule } from "@madarch/contract-ui";
export type IdentifiedUiModule = { readonly key: string; readonly module: UiModule };

export function uniqueExtensions(items: IdentifiedUiModule[]): IdentifiedUiModule[] {
  const owners = new Map<string, string>();
  const conflicts = new Set<string>();
  for (const { key, module } of items) {
    if (module.slot !== "object-extension") continue;
    const id = module.extensionId;
    const owner = key.slice(0, key.lastIndexOf(":"));
    if (owners.has(id) && owners.get(id) !== owner) conflicts.add(id);
    owners.set(id, owner);
  }

  return items.filter(({ module }) => module.slot !== "object-extension" || !conflicts.has(module.extensionId));
}
