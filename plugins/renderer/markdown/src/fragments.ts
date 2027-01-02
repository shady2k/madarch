import { splitSentenceRanges, splitSentences, type UiRenderOptions } from "@madarch/contract-ui";

export { splitSentences };

const BLOCK_SELECTOR = "p, li, blockquote, h1, h2, h3, h4, h5, h6";
const NESTED_BLOCK_SELECTOR = "p, ul, ol, li, blockquote, pre, table, h1, h2, h3, h4, h5, h6";

const hasTextSelection = (): boolean => Boolean(window.getSelection()?.toString().trim());

const isInteractiveTarget = (target: EventTarget | null): boolean =>
  typeof Element !== "undefined" && target instanceof Element && Boolean(target.closest("a, button"));

function createFragmentSpan(
  fragmentId: string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): HTMLSpanElement {
  const span = document.createElement("span");
  span.setAttribute("role", "button");
  span.setAttribute("tabindex", "0");
  span.setAttribute("data-fragment-id", fragmentId);
  span.className =
    "ui-fragment-hit cursor-pointer rounded-[var(--radius-control)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink data-[current=fragment]:bg-[var(--surface-hover)] data-[current=fragment]:underline data-[current=fragment]:decoration-dotted data-[current=fragment]:underline-offset-[3px]";
  const activate = () => {
    const text = span.textContent.trim();
    if (!text) return;
    onActivate({ type: "fragment", id: fragmentId, text });
  };
  span.addEventListener("click", (ev) => {
    if (isInteractiveTarget(ev.target) || hasTextSelection()) return;
    ev.stopPropagation();
    activate();
  });
  span.addEventListener("keydown", (ev) => {
    if (isInteractiveTarget(ev.target)) return;
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      ev.stopPropagation();
      activate();
    }
  });
  return span;
}

const isBlockElement = (node: Node): node is Element =>
  node.nodeType === Node.ELEMENT_NODE && (node as Element).matches(NESTED_BLOCK_SELECTOR);

const groupIndexFor = (offset: number, boundaries: readonly number[], len: number): number => {
  const idx = boundaries.findIndex((b) => offset < b);
  return idx >= 0 ? idx : len - 1;
};

const groupSpan = (offset: number, end: number, boundaries: readonly number[], len: number): [number, number] => {
  const startGroup = groupIndexFor(offset, boundaries, len);
  const lastIdx = boundaries.findIndex((b) => end <= b);
  return [startGroup, lastIdx >= 0 ? lastIdx : len - 1];
};

function sliceTextNode(
  node: Node,
  offset: number,
  boundaries: readonly number[],
  groups: Node[][],
): number {
  const text = node.textContent ?? "";
  const end = offset + text.length;
  let cursor = offset;
  for (let g = 0; g < groups.length; g += 1) {
    const gStart = g === 0 ? 0 : (boundaries[g - 1] ?? end);
    const gEnd = boundaries[g] ?? Number.POSITIVE_INFINITY;
    const from = Math.max(cursor, gStart);
    const to = Math.min(end, gEnd);
    if (to > from) {
      groups[g]?.push(document.createTextNode(text.slice(from - offset, to - offset)));
      cursor = to;
    }
  }
  return end;
}

function splitElementNode(
  node: Node,
  offset: number,
  boundaries: readonly number[],
  groups: Node[][],
  span: [number, number],
): void {
  const childGroups: Node[][] = groups.map(() => []);
  let childOffset = offset;
  for (const child of [...node.childNodes]) {
    childOffset = sliceNodeIntoGroups(child, childOffset, boundaries, childGroups);
  }
  for (let g = span[0]; g <= span[1]; g += 1) {
    const slice = childGroups[g];
    if (!slice?.length) continue;
    const clone = node.cloneNode(false);
    for (const part of slice) clone.appendChild(part);
    groups[g]?.push(clone);
  }
}

function sliceNodeIntoGroups(
  node: Node,
  offset: number,
  boundaries: readonly number[],
  groups: Node[][],
): number {
  if (node.nodeType === Node.TEXT_NODE) return sliceTextNode(node, offset, boundaries, groups);
  const textLen = (node.textContent ?? "").length;
  const end = offset + textLen;
  if (textLen === 0) {
    groups[groupIndexFor(offset, boundaries, groups.length)]?.push(node);
    return end;
  }
  const span = groupSpan(offset, end, boundaries, groups.length);
  if (span[0] === span[1]) {
    groups[span[0]]?.push(node);
    return end;
  }
  splitElementNode(node, offset, boundaries, groups, span);
  return end;
}

function partitionNodesBySentence(nodes: readonly Node[], splitText: boolean): Node[][] {
  const fullText = nodes.map((n) => n.textContent ?? "").join("");
  const ranges = splitText ? splitSentenceRanges(fullText) : [{ start: 0, end: fullText.length }];
  if (ranges.length <= 1) return [[...nodes]];
  const groups: Node[][] = ranges.map(() => []);
  const boundaries = ranges.map((r) => r.end);
  let offset = 0;
  for (const node of nodes) offset = sliceNodeIntoGroups(node, offset, boundaries, groups);
  return groups;
}

function buildFragmentForNodes(
  nodes: readonly Node[],
  splitText: boolean,
  nextId: () => string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): DocumentFragment {
  const groups = partitionNodesBySentence(nodes, splitText);
  const fragment = document.createDocumentFragment();
  for (const group of groups) {
    const hasContent = group.some((n) => (n.textContent ?? "").trim().length > 0);
    if (!hasContent) {
      for (const n of group) fragment.append(n);
      continue;
    }
    const span = createFragmentSpan(nextId(), onActivate);
    for (const n of group) span.append(n);
    fragment.append(span);
  }
  return fragment;
}

function wrapListItemInlineRuns(
  li: Element,
  nextId: () => string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): void {
  const nodes = [...li.childNodes];
  const out = document.createDocumentFragment();
  let run: Node[] = [];
  const flush = () => {
    if (!run.length) return;
    const hasText = run.some((n) => (n.textContent ?? "").trim().length > 0);
    if (hasText) out.append(buildFragmentForNodes(run, true, nextId, onActivate));
    else for (const n of run) out.append(n);
    run = [];
  };
  for (const node of nodes) {
    if (isBlockElement(node)) {
      flush();
      out.append(node);
    } else {
      run.push(node);
    }
  }
  flush();
  li.replaceChildren(out);
}

function wrapBlockSentences(
  block: Element,
  nextId: () => string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): void {
  const nodes = [...block.childNodes];
  if (!nodes.length || !block.textContent.trim()) return;
  const splitText = !/^H[1-6]$/i.test(block.tagName);
  block.replaceChildren(buildFragmentForNodes(nodes, splitText, nextId, onActivate));
}

/** Make every leaf sentence and list item inside a rendered Markdown root clickable for fragment inspection. */
export function attachInteractiveFragments(
  root: HTMLElement,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): void {
  let index = 0;
  const nextId = () => `s-${String(index++)}`;
  for (const block of root.querySelectorAll(BLOCK_SELECTOR)) {
    if (block.closest("pre")) continue;
    if (block.querySelector(NESTED_BLOCK_SELECTOR)) {
      if (block.tagName === "LI") wrapListItemInlineRuns(block, nextId, onActivate);
      continue;
    }
    wrapBlockSentences(block, nextId, onActivate);
  }
}
