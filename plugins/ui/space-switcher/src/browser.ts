import { element, record, type UiComponentContext, type UiComponentRender } from "@madarch/contract-ui";

function strProp(props: UiComponentContext["props"], key: string, fallback: string): string {
  const value = props?.[key];
  return typeof value === "string" && value.trim() ? value : fallback;
}

function itemSpace(item: unknown): string | undefined {
  const raw = typeof item === "string" ? item : record(item)?.space;
  return typeof raw === "string" && raw.trim() ? raw.trim() : undefined;
}

function fromItems(value: unknown): string[] {
  const items: unknown = record(value)?.items ?? value;
  if (!Array.isArray(items)) return [];
  return items.flatMap((item) => {
    const space = itemSpace(item);
    return space ? [space] : [];
  });
}

function resolveSpaces(ctx: UiComponentContext): string[] {
  const explicit = ctx.props?.spaces;
  const raw = Array.isArray(explicit)
    ? fromItems(explicit)
    : ctx.data !== undefined
      ? fromItems(ctx.data)
      : ctx.operations.flatMap((op) => (op.collection?.space ? [op.collection.space] : []));
  return [...new Set(raw)];
}

function applyFilter(selector: string, space: string): void {
  for (const node of document.querySelectorAll<HTMLElement>(selector)) {
    const itemSpaceName = node.dataset.space;
    if (itemSpaceName) node.hidden = Boolean(space) && itemSpaceName !== space;
  }
}

function buildSelect(
  spaces: readonly string[],
  selectId: string,
  labelText: string,
  allLabel: string,
  initial: string,
): HTMLSelectElement {
  const select = element("select");
  select.id = selectId;
  select.setAttribute("aria-label", labelText);
  const all = element("option", allLabel);
  all.value = "";
  select.append(all);
  for (const space of spaces) {
    const option = element("option", space);
    option.value = space;
    select.append(option);
  }
  select.value = spaces.includes(initial) ? initial : "";
  return select;
}

const spaceSwitcher: UiComponentRender = (ctx) => {
  const spaces = resolveSpaces(ctx);
  const labelText = strProp(ctx.props, "label", "Space");
  const selector = strProp(ctx.props, "targetSelector", "");
  const selectId = `space-switcher-${ctx.instanceId}`;
  const root = element("div", undefined, "ui-space-switcher");
  const label = element("label", labelText);
  label.htmlFor = selectId;
  const select = buildSelect(
    spaces,
    selectId,
    labelText,
    strProp(ctx.props, "allLabel", "All spaces"),
    strProp(ctx.props, "selected", ""),
  );
  root.dataset.selectedSpace = select.value;
  if (selector && select.value) applyFilter(selector, select.value);
  select.addEventListener("change", () => {
    root.dataset.selectedSpace = select.value;
    if (selector) applyFilter(selector, select.value);
    root.dispatchEvent(
      new CustomEvent("madarch:space-change", {
        detail: { instanceId: ctx.instanceId, space: select.value },
        bubbles: true,
      }),
    );
  });
  root.append(label, select);
  return root;
};

export default spaceSwitcher;
