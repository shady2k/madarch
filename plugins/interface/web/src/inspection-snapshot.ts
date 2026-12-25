import type { UiInspection } from "@madarch/contract-ui";

const marker = "[data-ui-inspect]";
const panel = '[data-testid="component-inspector"]';

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface Geometry {
  readonly rect: Pick<DOMRectReadOnly, "left" | "top" | "width" | "height">;
  readonly size: string;
  readonly padding: string;
  readonly gap: string;
}

interface Entry {
  readonly node: HTMLElement;
  readonly item: UiInspection;
}

interface Snapshot {
  readonly entries: readonly Entry[];
  readonly byNode: ReadonlyMap<HTMLElement, UiInspection>;
}

let cached: Snapshot | undefined;

function addRect(box: Box, rect: DOMRect | DOMRectReadOnly) {
  if (rect.width <= 0 || rect.height <= 0) return;
  box.left = Math.min(box.left, rect.left);
  box.top = Math.min(box.top, rect.top);
  box.right = Math.max(box.right, rect.right);
  box.bottom = Math.max(box.bottom, rect.bottom);
}

function addRects(box: Box, rects: DOMRectList) {
  for (let index = 0; index < rects.length; index += 1) {
    const rect = rects.item(index);
    if (rect) addRect(box, rect);
  }
}

function textVisible(node: Text): boolean {
  const style = node.parentElement ? getComputedStyle(node.parentElement) : undefined;
  return Boolean(style && style.visibility !== "hidden" && style.visibility !== "collapse");
}

function addText(box: Box, node: Text) {
  if (!node.textContent.trim() || !textVisible(node)) return;
  const range = document.createRange();
  range.selectNodeContents(node);
  addRects(box, range.getClientRects());
}

function measureElement(element: Element, box: Box, seen: { element?: Element }): boolean {
  const style = getComputedStyle(element);
  if (style.display === "none") return false;
  const painted = style.visibility !== "hidden" && style.visibility !== "collapse" && style.display !== "contents";
  if (painted) {
    addRects(box, element.getClientRects());
    if (!seen.element && element.getBoundingClientRect().width > 0) seen.element = element;
  }
  return true;
}

function walk(node: Node, box: Box, seen: { element?: Element }) {
  if (node.nodeType === Node.TEXT_NODE) {
    addText(box, node as Text);
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const element = node as Element;
  if (!measureElement(element, box, seen)) return;
  for (const child of element.childNodes) walk(child, box, seen);
}

function boxRect(box: Box): Pick<DOMRectReadOnly, "left" | "top" | "width" | "height"> | undefined {
  const width = Math.max(0, box.right - box.left);
  const height = Math.max(0, box.bottom - box.top);
  if (!width || !height) return undefined;
  return { left: box.left, top: box.top, width, height };
}

function paddingOf(element: Element | undefined): string {
  if (!element) return "—";
  const style = getComputedStyle(element);
  return [style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft].join(" / ");
}

function gapOf(node: HTMLElement): string {
  return node.parentElement ? getComputedStyle(node.parentElement).gap : "—";
}

function geometry(node: HTMLElement): Geometry | undefined {
  const box: Box = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  const seen: { element?: Element } = {};
  for (const child of node.childNodes) walk(child, box, seen);
  const rect = boxRect(box);
  if (!rect) return undefined;
  return {
    rect,
    size: `${String(Math.round(rect.width))} × ${String(Math.round(rect.height))} px`,
    padding: paddingOf(seen.element),
    gap: gapOf(node),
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

function buildSnapshot(): Snapshot {
  const index = pathIndex();
  const entries: Entry[] = [];
  const byNode = new Map<HTMLElement, UiInspection>();
  for (const node of document.querySelectorAll<HTMLElement>(marker)) {
    if (node.closest(panel)) continue;
    const id = node.dataset.uiInspect ?? "";
    const path = index(node, id);
    const bounds = geometry(node);
    if (!bounds) continue;
    const item: UiInspection = { id, path, ...bounds, props: node.dataset.uiInspectProps ?? "{}" };
    entries.push({ node, item });
    byNode.set(node, item);
  }
  cached = { entries, byNode };
  return cached;
}

export function readComponents(): UiInspection[] {
  return buildSnapshot().entries.map(({ item }) => item);
}

export function pickComponent(clientX: number, clientY: number): UiInspection | undefined {
  const target = document.elementFromPoint(clientX, clientY);
  if (!(target instanceof Element) || target.closest(panel)) return undefined;
  const node = target.closest<HTMLElement>(marker);
  if (!node) return undefined;
  return (cached ?? buildSnapshot()).byNode.get(node);
}

export function watchInspection(refresh: () => void) {
  const invalidate = () => {
    cached = undefined;
    refresh();
  };
  const observer = new MutationObserver((records) => {
    if (records.some(({ target }) => !(target instanceof Element ? target : target.parentElement)?.closest(panel)))
      invalidate();
  });
  observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  window.addEventListener("resize", invalidate);
  window.addEventListener("scroll", invalidate, true);
  return () => {
    observer.disconnect();
    window.removeEventListener("resize", invalidate);
    window.removeEventListener("scroll", invalidate, true);
  };
}
