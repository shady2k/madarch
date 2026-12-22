import { useEffect, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { recordTabs } from "./messages.ts";
import { activeCardTab, cardTabLabel, type cardExtensions } from "./object-extensions.tsx";

type Entries = ReturnType<typeof cardExtensions>["entries"];

const DETAILS_TAB = "records";

function selectedTab(
  base: readonly { readonly id: string }[],
  entries: Entries,
  selected?: string,
  preferred?: string,
) {
  const isBase = (id: string): boolean => base.some((item) => item.id === id);
  if (selected && isBase(selected)) return selected;
  if (!selected && preferred && isBase(preferred)) return preferred;
  return activeCardTab(entries, selected, preferred, DETAILS_TAB);
}

export function useObjectTabs(context: UiComponentContext, entries: Entries) {
  const [editing, setEditing] = useState(false);
  const [selected, setTab] = useState<string>();
  const base = recordTabs();
  const extensions = entries.filter((item) => item.extension.kind === "tab");
  const active = selectedTab(base, extensions, selected, context.objectCardOptions?.defaultTab);
  useEffect(() => {
    if (context.discoveryCurrent === true && selected && selected !== active) setTab(active);
  }, [active, context.discoveryCurrent, selected]);
  return {
    items: [...base, ...extensions.map((entry) => ({ id: entry.extensionId, label: cardTabLabel(entry) }))],
    tab: editing ? DETAILS_TAB : active,
    setTab: (id: string) => {
      setEditing(false);
      setTab(id);
    },
    editing,
    onClose: () => {
      setEditing(false);
    },
    onToggleEdit: () => {
      setTab(DETAILS_TAB);
      setEditing((value) => !value);
    },
  };
}
