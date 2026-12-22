import { useEffect, useState } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";
import { recordTabs, t } from "./messages.ts";
import { milestoneTabItems } from "./summary-card.tsx";
import { activeCardTab, cardTabLabel, type cardExtensions } from "./object-extensions.tsx";

type Entries = ReturnType<typeof cardExtensions>["entries"];

const firstTab = (base: readonly { readonly id: string }[], details: string) => base[0]?.id ?? details;

function selectedTab(
  base: readonly { readonly id: string }[],
  entries: Entries,
  details: string,
  selected?: string,
  preferred?: string,
) {
  const isBase = (id: string): boolean => base.some((item) => item.id === id);
  if (selected && isBase(selected)) return selected;
  if (!selected && preferred && isBase(preferred)) return preferred;
  const fallback = selected ? details : firstTab(base, details);
  return activeCardTab(entries, selected, preferred, fallback);
}

export function useObjectTabs(context: UiComponentContext, milestone: boolean, count: number, entries: Entries) {
  const [editing, setEditing] = useState(false);
  const [selected, setTab] = useState<string>();
  const base = milestone ? milestoneTabItems(count) : recordTabs();
  const extensions = entries.filter((item) => item.extension.kind === "tab");
  const details = milestone ? "details" : "records";
  const active = selectedTab(base, extensions, details, selected, context.objectCardOptions?.defaultTab);
  useEffect(() => {
    if (context.discoveryCurrent === true && selected && selected !== active) setTab(active);
  }, [active, context.discoveryCurrent, selected]);
  return {
    label: milestone ? t("milestone-tabs") : undefined,
    items: [...base, ...extensions.map((entry) => ({ id: entry.extensionId, label: cardTabLabel(entry) }))],
    tab: editing ? details : active,
    setTab: (id: string) => {
      setEditing(false);
      setTab(id);
    },
    editing,
    onClose: () => {
      setEditing(false);
    },
    onToggleEdit: () => {
      setTab(details);
      setEditing((value) => !value);
    },
  };
}
