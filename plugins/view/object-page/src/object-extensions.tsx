import type { BodyProps } from "./record-view-meta.ts";
import { useMemo } from "react";
import { messages } from "@madarch/contract-i18n";
import type { UiComponentContext, UiObjectCardContext } from "@madarch/contract-ui";

export function useCardExtensions({
  context,
  target,
  loaded,
  onChanged,
}: Pick<BodyProps, "context" | "target" | "loaded" | "onChanged">) {
  const { operation, id } = target;
  const revision = loaded.entity.version;
  const operations = useMemo(() => context.operations.map((op) => op.name), [context.operations]);
  const { entityKind, entries } = cardExtensions(context, operation, operations);
  const { reload } = context;
  const card = useMemo(
    () => cardRuntime(reload, id, entityKind, operations, revision, onChanged),
    [reload, id, entityKind, operations, revision, onChanged],
  );
  return { entries, card };
}

export function cardExtensions(
  context: Pick<UiComponentContext, "operations" | "discoveryCurrent" | "hasReactComponent" | "objectExtensions">,
  operation: string,
  operations: readonly string[],
) {
  const entityKind = context.operations.find((op) => op.name === operation)?.entityKind;
  const available = context.discoveryCurrent && entityKind ? (context.objectExtensions ?? []) : [];
  const entries = available
    .filter(
      ({ extension }) =>
        extension.entityKind === entityKind &&
        context.hasReactComponent?.(extension.node.componentId) &&
        extension.requiresAll.every((name) => operations.includes(name)),
    )
    .sort((a, b) => (a.extension.order ?? 0) - (b.extension.order ?? 0) || (a.extensionId < b.extensionId ? -1 : 1));
  return { entityKind, entries };
}

type Entry = ReturnType<typeof cardExtensions>["entries"][number];

export function cardTabLabel({ extensionId, extension }: Entry): string {
  return extension.locales?.en?.label
    ? messages(`object-extension.${extensionId}`, extension.locales)("label")
    : extension.label;
}

export function activeCardTab(
  tabs: readonly Entry[],
  selected?: string,
  preferred?: string,
  fallback = "details",
): string {
  const exists = (id: string | undefined) => tabs.some((tab) => tab.extensionId === id);
  if (selected && exists(selected)) return selected;
  if (selected) return fallback;
  if (preferred && exists(preferred)) return preferred;
  return priorityTab(tabs) ?? fallback;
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

function cardRuntime(
  reload: UiComponentContext["reload"],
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
      reload?.();
    },
  };
}
