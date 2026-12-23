import { record, type WorkspaceNavigation, type WorkspaceNavigationView } from "@madarch/contract-ui";

const PIN_KEY = "madarch.sidebar.pins";

export interface NavigationInfo {
  readonly workspaceId: string;
  readonly principalId: string;
  readonly navigation: WorkspaceNavigation;
  readonly pinnedViews: readonly WorkspaceNavigationView[];
}

const optStr = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

function parseView(raw: unknown): WorkspaceNavigationView | undefined {
  const row = record(raw);
  const operation = optStr(row?.operation);
  const view = optStr(row?.view);
  return operation && view ? { operation, view } : undefined;
}

function parseViews(raw: unknown): readonly WorkspaceNavigationView[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  return raw.flatMap((item) => {
    const view = parseView(item);
    if (!view) return [];
    const key = JSON.stringify([view.operation, view.view]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [view];
  });
}

function parseNavigation(raw: unknown): WorkspaceNavigation {
  const nav = record(raw);
  const pages = Array.isArray(nav?.pages)
    ? nav.pages.filter((page): page is string => typeof page === "string" && page.trim() !== "")
    : [];
  return { pages: [...new Set(pages)], views: parseViews(nav?.views) };
}

function pinnedKey(workspaceId: string, principalId: string): string {
  return `${PIN_KEY}:${JSON.stringify([workspaceId, principalId])}`;
}

function readPinnedViews(workspaceId: string, principalId: string): readonly WorkspaceNavigationView[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(pinnedKey(workspaceId, principalId)) ?? "[]");
    return parseViews(raw);
  } catch {
    return [];
  }
}

export function parseNavigationInfo(raw: unknown): NavigationInfo | null {
  const data = record(raw);
  const workspaceId = optStr(data?.workspaceId);
  const principalId = optStr(data?.principalId);
  if (!workspaceId || !principalId) return null;
  return {
    workspaceId,
    principalId,
    navigation: parseNavigation(data?.navigation),
    pinnedViews: readPinnedViews(workspaceId, principalId),
  };
}
