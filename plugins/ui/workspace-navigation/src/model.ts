import type {
  UiWorkspaceNavigationPageOption,
  UiWorkspaceNavigationViewOption,
  WorkspaceNavigation,
} from "@madarch/contract-ui";

type PageOption = UiWorkspaceNavigationPageOption;
type ViewOption = UiWorkspaceNavigationViewOption;

export const viewKey = (view: { readonly operation: string; readonly view: string }): string =>
  JSON.stringify([view.operation, view.view]);

export function orderedPages(options: readonly PageOption[], value: WorkspaceNavigation): PageOption[] {
  const byId = new Map(options.map((option) => [option.id, option]));
  return value.pages.flatMap((id) => {
    const option = byId.get(id);
    return option ? [option] : [];
  });
}

export function availablePages(options: readonly PageOption[], value: WorkspaceNavigation): PageOption[] {
  const selected = new Set(value.pages);
  return options.filter((option) => !selected.has(option.id));
}

export function orderedViews(options: readonly ViewOption[], value: WorkspaceNavigation): ViewOption[] {
  const byKey = new Map(options.map((option) => [viewKey(option), option]));
  return value.views.flatMap((view) => {
    const option = byKey.get(viewKey(view));
    return option ? [option] : [];
  });
}

export function availableViews(options: readonly ViewOption[], value: WorkspaceNavigation): ViewOption[] {
  const selected = new Set(value.views.map(viewKey));
  return options.filter((option) => !selected.has(viewKey(option)));
}

export function togglePage(value: WorkspaceNavigation, id: string): WorkspaceNavigation {
  const selected = value.pages.includes(id);
  return { ...value, pages: selected ? value.pages.filter((page) => page !== id) : [...value.pages, id] };
}

export function toggleView(value: WorkspaceNavigation, view: { operation: string; view: string }): WorkspaceNavigation {
  const key = viewKey(view);
  const selected = value.views.some((entry) => viewKey(entry) === key);
  const views = selected
    ? value.views.filter((entry) => viewKey(entry) !== key)
    : [...value.views, { operation: view.operation, view: view.view }];
  return { ...value, views };
}

function neighbor(keys: readonly string[], index: number, delta: number, known: ReadonlySet<string>): number {
  for (let current = index + delta; current >= 0 && current < keys.length; current += delta) {
    const key = keys[current];
    if (key !== undefined && known.has(key)) return current;
  }
  return -1;
}

function swap<T>(items: readonly T[], left: number, right: number): T[] {
  const next = [...items];
  const from = next[left];
  const to = next[right];
  if (from === undefined || to === undefined) return next;
  next[left] = to;
  next[right] = from;
  return next;
}

export function movePage(
  value: WorkspaceNavigation,
  id: string,
  delta: number,
  known: ReadonlySet<string>,
): WorkspaceNavigation {
  const index = value.pages.indexOf(id);
  const target = index < 0 ? -1 : neighbor(value.pages, index, delta, known);
  return target < 0 ? value : { ...value, pages: swap(value.pages, index, target) };
}

export function moveView(
  value: WorkspaceNavigation,
  key: string,
  delta: number,
  known: ReadonlySet<string>,
): WorkspaceNavigation {
  const index = value.views.findIndex((entry) => viewKey(entry) === key);
  const keys = value.views.map(viewKey);
  const target = index < 0 ? -1 : neighbor(keys, index, delta, known);
  return target < 0 ? value : { ...value, views: swap(value.views, index, target) };
}

export interface PreviewView {
  readonly key: string;
  readonly option: ViewOption;
  readonly pinned: boolean;
}

export function previewViews(
  options: readonly ViewOption[],
  value: WorkspaceNavigation,
  pinnedOptions: readonly ViewOption[],
): PreviewView[] {
  const byKey = new Map(options.map((option) => [viewKey(option), option]));
  const pinned = new Set(pinnedOptions.map(viewKey));
  const selected = value.views.flatMap((view) => {
    const key = viewKey(view);
    const option = byKey.get(key);
    return option ? [{ key, option, pinned: pinned.has(key) }] : [];
  });
  const selectedKeys = new Set(selected.map((entry) => entry.key));
  const extra = pinnedOptions.flatMap((option) => {
    const key = viewKey(option);
    return !selectedKeys.has(key) && byKey.has(key) ? [{ key, option, pinned: true }] : [];
  });
  return [...selected, ...extra];
}
