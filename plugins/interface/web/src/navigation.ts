import type { OperationDescriptor } from "@madarch/contract-operations";
import { element, link, mount } from "./dom.ts";

export function navigation(operations: readonly OperationDescriptor[]): void {
  const nav = mount("#navigation");
  const pinned = [link("Operations", "operations"), link("Plugins", "plugins")];
  nav.replaceChildren(...pinned);
  const spaces = new Map<string, HTMLElement[]>();
  for (const operation of operations) {
    const metadata = operation.collection;
    if (!metadata) continue;
    const items = spaces.get(metadata.space) ?? [];
    items.push(link(metadata.label, "collection", operation.name));
    spaces.set(metadata.space, items);
  }
  if (!spaces.size) return;
  const filter = element("select");
  filter.setAttribute("aria-label", "Space");
  filter.append(element("option", "All spaces"));
  const groups = new Map<string, HTMLElement>();
  for (const [space, items] of spaces) {
    filter.append(element("option", space));
    const group = element("section");
    group.append(element("h2", space), ...items);
    groups.set(space, group);
    nav.append(group);
  }
  nav.insertBefore(filter, pinned[0] ?? null);
  filter.addEventListener("change", () => {
    for (const [name, group] of groups) group.hidden = filter.selectedIndex > 0 && name !== filter.value;
  });
}

export function activeNavigation(view: string, name: string | undefined): void {
  const active = view === "collection" ? link("", view, name ?? "").hash : link("", view).hash;
  for (const item of mount("#navigation").querySelectorAll("a")) {
    if (item.hash === active) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  }
}
