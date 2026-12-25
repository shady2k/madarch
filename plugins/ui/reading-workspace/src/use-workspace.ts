import { useState } from "react";
import type {
  UiReadingHistoryItem,
  UiReadingWorkspacePage,
  UiReadingWorkspaceProps,
  UiReadingWorkspaceTab,
} from "@madarch/contract-ui";
import { historyEntry, normalizeTab } from "./labels.ts";

export function useWorkspace(raw: UiReadingWorkspaceProps, pages: readonly UiReadingWorkspacePage[]) {
  const [tab, setTab] = useState<UiReadingWorkspaceTab>(normalizeTab(raw.defaultTab));
  const [pageId, setPageId] = useState<string | undefined>(
    () => raw.activePageId ?? raw.defaultPageId ?? pages[0]?.id,
  );
  const [query, setQuery] = useState("");
  const [history, setHistory] = useState<UiReadingHistoryItem[]>(() =>
    Array.isArray(raw.history) ? [...raw.history] : [],
  );
  const activeId = raw.activePageId ?? pageId;
  const activePage = pages.find((page) => page.id === activeId);
  const selectTab = (id: string): void => {
    const next = normalizeTab(id);
    setTab(next);
    raw.onTabChange?.(next);
  };
  const openPage = (page: UiReadingWorkspacePage): void => {
    if (raw.activePageId === undefined) setPageId(page.id);
    const entry = historyEntry(page);
    setHistory((current) => [
      entry,
      ...current.filter((item) => (item.pageId ?? item.id) !== page.id),
    ]);
    raw.onPageOpen?.(page);
    raw.onPageChange?.(page.id);
  };
  return { tab, query, setQuery, history, activePage, selectTab, openPage };
}
