const marker = "[data-ui-inspect]";

function geometry(node: HTMLElement) {
  const element = node.firstElementChild;
  if (!(element instanceof HTMLElement || element instanceof SVGElement)) return;
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(element);
  if (!rect.width || !rect.height || style.visibility === "hidden") return;
  return {
    rect,
    size: `${String(Math.round(rect.width))} × ${String(Math.round(rect.height))} px`,
    padding: [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(" / "),
    gap: node.parentElement ? getComputedStyle(node.parentElement).gap : "—",
  };
}

function pathIndex() {
  const paths = new Map<Element, string>();
  const counts = new Map<Element | null, Map<string, number>>();
  return (node: Element, id: string) => {
    const parent = node.parentElement?.closest(marker) ?? null;
    const siblings = counts.get(parent) ?? new Map<string, number>();
    counts.set(parent, siblings);
    const sequence = (siblings.get(id) ?? 0) + 1;
    siblings.set(id, sequence);
    const ancestor = parent ? paths.get(parent) : undefined;
    const path = `${ancestor ? `${ancestor} / ` : ""}${id}[${String(sequence)}]`;
    paths.set(node, path);
    return path;
  };
}

export function readComponents() {
  const index = pathIndex();
  return [...document.querySelectorAll<HTMLElement>(marker)].flatMap((node) => {
    if (node.closest('[data-testid="component-inspector"]')) return [];
    const id = node.dataset.uiInspect ?? "";
    const path = index(node, id);
    const bounds = geometry(node);
    return bounds ? [{ id, path, ...bounds, props: node.dataset.uiInspectProps ?? "{}" }] : [];
  });
}

export function watchInspection(refresh: () => void) {
  const panel = '[data-testid="component-inspector"]';
  const observer = new MutationObserver((records) => {
    if (records.some(({ target }) => !(target instanceof Element ? target : target.parentElement)?.closest(panel)))
      refresh();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  window.addEventListener("resize", refresh);
  window.addEventListener("scroll", refresh, true);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", refresh);
    window.removeEventListener("scroll", refresh, true);
  };
}
