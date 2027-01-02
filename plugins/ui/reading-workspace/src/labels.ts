import type {
  UiReadingHistoryItem,
  UiReadingWorkspaceLabels,
  UiReadingWorkspacePage,
  UiReadingWorkspaceProps,
  UiReadingWorkspaceTab,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

export const str = (value: string | undefined): string | undefined =>
  typeof value === "string" && value.trim() ? value : undefined;

export function normalizeTab(value: string | undefined): UiReadingWorkspaceTab {
  return value === "search" || value === "history" ? value : "pages";
}

export function workspaceLabels(raw: UiReadingWorkspaceProps) {
  const labels = raw.labels ?? {};
  const pick = (key: keyof UiReadingWorkspaceLabels, fallback: string): string => {
    const value = labels[key];
    return typeof value === "string" && value.trim() ? value : fallback;
  };
  return {
    pages: pick("pages", t("pages")),
    search: pick("search", t("search")),
    history: pick("history", t("history")),
    details: pick("details", t("details")),
    searchPlaceholder: str(raw.searchPlaceholder) ?? pick("searchPlaceholder", t("search-placeholder")),
    emptyPages: pick("emptyPages", t("empty-pages")),
    emptySearch: pick("emptySearch", t("empty-search")),
    emptyHistory: pick("emptyHistory", t("empty-history")),
    pageLabel: pick("pageLabel", t("page-label")),
    contextLabel: pick("contextLabel", t("context-label")),
    recordsLabel: pick("recordsLabel", t("records-label")),
  };
}

export function historyEntry(page: UiReadingWorkspacePage): UiReadingHistoryItem {
  return {
    id: `local:${page.id}`,
    title: page.title,
    pageId: page.id,
    ...(page.context ? { context: page.context } : {}),
  };
}
