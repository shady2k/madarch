import { messages } from "@madarch/contract-i18n";
import type { UiComponentContext, UiObjectCardContext } from "@madarch/contract-ui";

export function cardExtensions(context: UiComponentContext, operation: string) {
  const entityKind = context.operations.find((op) => op.name === operation)?.entityKind;
  const operations = context.operations.map((op) => op.name);
  const available = context.discoveryCurrent && entityKind ? (context.objectExtensions ?? []) : [];
  const entries = available
    .filter(
      ({ extension }) =>
        extension.entityKind === entityKind &&
        context.hasReactComponent?.(extension.node.componentId) &&
        extension.requiresAll.every((name) => operations.includes(name)),
    )
    .sort((a, b) => (a.extension.order ?? 0) - (b.extension.order ?? 0) || (a.extensionId < b.extensionId ? -1 : 1));
  return { entityKind, operations, entries };
}

type Entry = ReturnType<typeof cardExtensions>["entries"][number];

export function cardTabLabel({ extensionId, extension }: Entry): string {
  return extension.locales?.en?.label
    ? messages(`object-extension.${extensionId}`, extension.locales)("label")
    : extension.label;
}

export function activeCardTab(tabs: readonly Entry[], selected?: string, preferred?: string): string {
  const exists = (id: string | undefined) => id === "details" || tabs.some((tab) => tab.extensionId === id);
  if (selected && exists(selected)) return selected;
  if (selected) return "details";
  if (preferred && exists(preferred)) return preferred;
  return priorityTab(tabs) ?? "details";
}

function priorityTab(tabs: readonly Entry[]): string | undefined {
  let best: Entry | undefined;
  let priority = -Infinity;
  for (const tab of tabs) {
    if (tab.extension.kind !== "tab" || tab.extension.defaultPriority === undefined) continue;
    if (tab.extension.defaultPriority <= priority) continue;
    best = tab;
    priority = tab.extension.defaultPriority;
  }
  return best?.extensionId;
}

export function cardExtensionView(context: UiComponentContext, card: UiObjectCardContext | undefined, entry: Entry) {
  const { extensionId, extension } = entry;
  return (
    card &&
    context.renderObjectExtension?.(
      extension.node,
      card,
      `${context.instanceId}:${card.entityKind}:${card.id}:${extensionId}:${extension.node.instanceId}`,
    )
  );
}

export function cardRuntime(
  context: UiComponentContext,
  id: string,
  entityKind: string | undefined,
  availableOperations: readonly string[],
  revision: unknown,
  refresh: () => void,
): UiObjectCardContext | undefined {
  if (!entityKind) return undefined;
  return {
    id,
    entityKind,
    availableOperations,
    ...(typeof revision === "number" && Number.isSafeInteger(revision) ? { revision } : {}),
    reload: () => {
      refresh();
      context.reload?.();
    },
  };
}
