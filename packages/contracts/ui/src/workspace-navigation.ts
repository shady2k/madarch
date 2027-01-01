import { record } from "./helpers.ts";
import { DEFAULT_COLLECTION_VIEW } from "./navigation.ts";
import type { WorkspaceNavigation, WorkspaceNavigationView } from "@madarch/contract-workspace-state";

export interface UiWorkspaceNavigationPageOption {
  readonly id: string;
  readonly label: string;
  readonly icon?: string;
  readonly section?: "top" | "bottom";
  readonly available?: boolean;
  readonly hasNav?: boolean;
  readonly hidden?: boolean;
  readonly requiresAll?: readonly string[];
  readonly anyOperation?: readonly string[];
}

export interface UiWorkspaceNavigationViewOption extends WorkspaceNavigationView {
  readonly label: string;
  readonly group?: string;
}

export interface UiWorkspaceNavigationStatus {
  readonly tone: "success" | "error";
  readonly message: string;
}

export interface UiWorkspaceNavigationProps {
  readonly pages: readonly UiWorkspaceNavigationPageOption[];
  readonly views: readonly UiWorkspaceNavigationViewOption[];
  readonly value: WorkspaceNavigation;
  readonly pinnedViews?: readonly UiWorkspaceNavigationViewOption[];
  readonly counts?: ReadonlyMap<string, number>;
  readonly disabled?: boolean;
  readonly dirty?: boolean;
  readonly saving?: boolean;
  readonly status?: UiWorkspaceNavigationStatus;
  readonly onChange: (next: WorkspaceNavigation) => void;
  readonly onSave: () => void;
  readonly onReset?: () => void;
}

export interface UiNavigationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface UiNavigationPinScope {
  readonly workspaceId: string;
  readonly principalId: string;
}

export const NAVIGATION_PINS_EVENT = "madarch-sidebar-pins";
const NAVIGATION_PINS_KEY = "madarch.sidebar.pins";
const EMPTY_PINS = "[]";
const DEFAULT_BOTTOM_RANK: Readonly<Record<string, number>> = {
  automations: 0,
  events: 1,
  settings: 2,
};

export function navigationViewKey(view: { readonly operation: string; readonly view: string }): string {
  return JSON.stringify([view.operation, view.view]);
}

export function navigationPinsStorageKey(scope?: UiNavigationPinScope): string {
  return scope
    ? `${NAVIGATION_PINS_KEY}:${JSON.stringify([scope.workspaceId, scope.principalId])}`
    : NAVIGATION_PINS_KEY;
}

export function readNavigationPins(storage: UiNavigationStorage | undefined, scope?: UiNavigationPinScope): string {
  if (!storage) return EMPTY_PINS;
  try {
    return storage.getItem(navigationPinsStorageKey(scope)) ?? EMPTY_PINS;
  } catch {
    return EMPTY_PINS;
  }
}

type PinValue = string | number | boolean | null | undefined | readonly PinValue[] | { readonly [key: string]: PinValue };
function parsePinItem(item: PinValue): WorkspaceNavigationView | undefined {
  if (typeof item === "string") return item ? { operation: item, view: DEFAULT_COLLECTION_VIEW } : undefined;
  const row = record(item);
  if (typeof row?.operation !== "string" || !row.operation || typeof row.view !== "string" || !row.view)
    return undefined;
  return { operation: row.operation, view: row.view };
}

export function parseNavigationPins(raw: string): readonly WorkspaceNavigationView[] {
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const seen = new Set<string>();
    const pins: WorkspaceNavigationView[] = [];
    for (const item of value) {
      const view = parsePinItem(item as PinValue);
      if (!view) continue;
      const key = navigationViewKey(view);
      if (seen.has(key)) continue;
      seen.add(key);
      pins.push(view);
    }
    return pins;
  } catch {
    /* Stale browser data does not break navigation. */
    return [];
  }
}

export function toggledNavigationPins(
  existing: readonly WorkspaceNavigationView[],
  target: WorkspaceNavigationView,
): readonly WorkspaceNavigationView[] {
  const pins = new Map(existing.map((item) => [navigationViewKey(item), item]));
  const key = navigationViewKey(target);
  if (!pins.delete(key)) pins.set(key, { operation: target.operation, view: target.view });
  return [...pins.values()];
}

export function writeNavigationPins(
  storage: UiNavigationStorage | undefined,
  scope: UiNavigationPinScope | undefined,
  views: readonly WorkspaceNavigationView[],
): boolean {
  if (!storage) return false;
  try {
    storage.setItem(navigationPinsStorageKey(scope), JSON.stringify(views));
    return true;
  } catch {
    /* Restricted storage does not break navigation. */
    return false;
  }
}

function pageCanSee(
  option: UiWorkspaceNavigationPageOption,
  operations: readonly { readonly name: string }[],
): boolean {
  if (option.available === false || option.hidden) return false;
  const names = new Set(operations.map((operation) => operation.name));
  if ((option.requiresAll ?? []).some((name) => !names.has(name))) return false;
  const any = option.anyOperation;
  return !any?.length || any.some((name) => names.has(name));
}

export function resolveNavigationPages(
  options: readonly UiWorkspaceNavigationPageOption[],
  operations: readonly { readonly name: string }[],
  navigation: WorkspaceNavigation | null,
): readonly UiWorkspaceNavigationPageOption[] {
  const visible = options.filter((option) => pageCanSee(option, operations));
  if (navigation) {
    const byId = new Map(visible.map((option) => [option.id, option]));
    return navigation.pages.flatMap((id) => {
      const option = byId.get(id);
      return option ? [option] : [];
    });
  }
  const defaults = visible.filter((option) => option.id === "home" || option.hasNav !== false);
  const home = defaults.filter((option) => option.id === "home");
  const top = defaults.filter((option) => option.id !== "home" && (option.section ?? "top") !== "bottom");
  const bottom = defaults
    .filter((option) => option.id !== "home" && option.section === "bottom")
    .sort((a, b) => (DEFAULT_BOTTOM_RANK[a.id] ?? 99) - (DEFAULT_BOTTOM_RANK[b.id] ?? 99));
  return [...home, ...top, ...bottom];
}

export function defaultWorkspaceNavigation(
  pages: readonly UiWorkspaceNavigationPageOption[],
  views: readonly UiWorkspaceNavigationViewOption[],
  operations: readonly { readonly name: string }[],
): WorkspaceNavigation {
  return {
    pages: resolveNavigationPages(pages, operations, null).map((page) => page.id),
    views: views
      .filter((view) => view.view === DEFAULT_COLLECTION_VIEW)
      .map(({ operation, view }) => ({ operation, view })),
  };
}

export function resolveNavigationViews(
  options: readonly UiWorkspaceNavigationViewOption[],
  availability: {
    readonly navigation: WorkspaceNavigation | null;
    readonly pins: ReadonlySet<string>;
    readonly counts?: ReadonlyMap<string, number>;
  },
): readonly UiWorkspaceNavigationViewOption[] {
  const order = availability.navigation
    ? new Map(availability.navigation.views.map((view, index) => [navigationViewKey(view), index]))
    : undefined;
  const visible = options.filter((option) => {
    const key = navigationViewKey(option);
    const common = order ? order.has(key) : option.view === DEFAULT_COLLECTION_VIEW;
    const count = availability.counts?.get(option.operation) ?? 0;
    return availability.pins.has(key) || (common && count > 0);
  });
  return visible
    .map((option, index) => ({ option, index }))
    .sort((left, right) => {
      const leftRank = order?.get(navigationViewKey(left.option)) ?? Infinity;
      const rightRank = order?.get(navigationViewKey(right.option)) ?? Infinity;
      return leftRank === rightRank ? left.index - right.index : leftRank - rightRank;
    })
    .map((entry) => entry.option);
}
