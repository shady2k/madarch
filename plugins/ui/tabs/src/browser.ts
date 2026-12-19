import { element, link, record, route, type UiComponentContext, type UiComponentRender } from "@madarch/contract-ui";

interface TabItem {
  readonly id: string;
  readonly label: string;
  readonly path?: readonly string[];
  readonly href?: string;
  readonly active?: boolean;
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function tabPath(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const parts = value.filter((p): p is string => typeof p === "string");
  return parts.length ? parts : undefined;
}

function optionalTabFields(row: Record<string, unknown>) {
  const path = tabPath(row.path);
  const href = nonEmpty(row.href);
  return {
    ...(path ? { path } : {}),
    ...(href ? { href } : {}),
    ...(row.active === true ? { active: true } : {}),
  };
}

function parseTab(raw: unknown): TabItem | undefined {
  const row = record(raw);
  const label = row ? nonEmpty(row.label)?.trim() : undefined;
  if (!row || !label) return undefined;
  return { id: nonEmpty(row.id) ?? label, label, ...optionalTabFields(row) };
}

function tabsFromOperations(ctx: UiComponentContext): TabItem[] {
  const space = nonEmpty(ctx.props?.space);
  const ops = ctx.operations.flatMap((op) => {
    const meta = op.collection;
    if (!meta || (space && meta.space !== space)) return [];
    return [{ id: op.name, label: meta.label, path: ["collection", op.name] }];
  });
  if (ctx.props?.includeSystem === true) {
    return [
      { id: "operations", label: "Operations", path: ["operations"] },
      { id: "plugins", label: "Plugins", path: ["plugins"] },
      ...ops,
    ];
  }
  return ops;
}

function resolveTabs(ctx: UiComponentContext): TabItem[] {
  const raw = ctx.props?.tabs ?? record(ctx.data)?.items ?? ctx.data;
  if (Array.isArray(raw)) return raw.map(parseTab).filter((item): item is TabItem => item !== undefined);
  return tabsFromOperations(ctx);
}

function currentHash(): string {
  const [view, name] = route();
  return view === "collection" || view === "page"
    ? link("", view, name ?? "").hash
    : link("", view || "operations").hash;
}

function tabAnchor(tab: TabItem): HTMLAnchorElement {
  if (tab.path) return link(tab.label, ...tab.path);
  const anchor = element("a", tab.label);
  anchor.href = tab.href ?? `#${encodeURIComponent(tab.id)}`;
  return anchor;
}

function markTab(anchor: HTMLAnchorElement, selected: boolean): void {
  anchor.setAttribute("aria-selected", selected ? "true" : "false");
  if (selected) anchor.setAttribute("aria-current", "page");
  else anchor.removeAttribute("aria-current");
}

function attachTab(
  nav: HTMLElement,
  anchors: Map<string, HTMLAnchorElement>,
  instanceId: string,
  tab: TabItem,
  selected: boolean,
): void {
  const anchor = tabAnchor(tab);
  anchor.id = `tab-${instanceId}-${tab.id}`;
  anchor.setAttribute("role", "tab");
  markTab(anchor, selected);
  if (selected) nav.dataset.activeTab = tab.id;
  anchor.addEventListener("click", (event) => {
    if (!tab.path && !tab.href) event.preventDefault();
    for (const [id, el] of anchors) markTab(el, id === tab.id);
    nav.dataset.activeTab = tab.id;
    nav.dispatchEvent(new CustomEvent("madarch:tab-change", { detail: { instanceId, tabId: tab.id }, bubbles: true }));
  });
  anchors.set(tab.id, anchor);
  nav.append(anchor);
}

const tabsComponent: UiComponentRender = (ctx) => {
  const label = nonEmpty(ctx.props?.label) ?? "Workspace tabs";
  const activeId = nonEmpty(ctx.props?.activeId);
  const nav = element("nav", undefined, "ui-tabs");
  nav.setAttribute("role", "tablist");
  nav.setAttribute("aria-label", label);
  const activeHash = currentHash();
  const anchors = new Map<string, HTMLAnchorElement>();
  for (const tab of resolveTabs(ctx)) {
    const anchorHash = tabAnchor(tab).hash;
    const isActive = activeId ? tab.id === activeId : (tab.active ?? anchorHash === activeHash);
    attachTab(nav, anchors, ctx.instanceId, tab, isActive);
  }
  return nav;
};

export default tabsComponent;
