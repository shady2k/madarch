import { element, link, type UiSlots } from "@madarch/contract-ui";

const navigation: UiSlots["navigation"] = (operations) => {
  const nav = element("div");
  const spaces = new Map<string, HTMLElement[]>();
  for (const operation of operations) {
    const metadata = operation.collection;
    if (!metadata) continue;
    const items = spaces.get(metadata.space) ?? [];
    items.push(link(metadata.label, "collection", operation.name));
    spaces.set(metadata.space, items);
  }
  if (!spaces.size) return nav;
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
  nav.prepend(filter);
  filter.addEventListener("change", () => {
    for (const [name, group] of groups) group.hidden = filter.selectedIndex > 0 && name !== filter.value;
  });
  return nav;
};

export default navigation;
