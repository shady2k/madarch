import type { UiRenderOptions } from "@madarch/contract-ui";

const BLOCK_SELECTOR = "p, li, blockquote, h1, h2, h3, h4, h5, h6";
const NESTED_BLOCK_SELECTOR = "p, ul, ol, li, blockquote, pre, table, h1, h2, h3, h4, h5, h6";
const ABBREVIATION_RE =
  /(?:^|[\s(["\x27«])(?:e\.g|i\.e|etc|vs|cf|mr|mrs|ms|dr|т\.д|т\.п|т\.е|т\.к|см|стр|рис|др|пр|г|гг|ул|д|в|н\.э)\.$/i;
const BOUNDARY_RE = /([.!?…]+)(\s+)/gu;

function isRealBoundary(candidate: string, punct: string, rest: string): boolean {
  if (!rest.trim()) return false;
  if (ABBREVIATION_RE.test(candidate.trim())) return false;
  return !(punct === "." && /^\d/.test(rest));
}

/** Split plain text into non-empty sentence slices, preserving trailing delimiters and keeping abbreviations intact. */
export function splitSentences(text: string): readonly string[] {
  if (!text) return [];
  const parts: string[] = [];
  let start = 0;
  for (const match of text.matchAll(BOUNDARY_RE)) {
    const idx = match.index;
    const punct = match[1] ?? "";
    const space = match[2] ?? "";
    const end = idx + punct.length;
    if (!isRealBoundary(text.slice(start, end), punct, text.slice(end + space.length))) continue;
    parts.push(text.slice(start, end + space.length));
    start = end + space.length;
  }
  if (start < text.length) parts.push(text.slice(start));
  return parts;
}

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

function pushTextSlices(groups: Node[][], slices: readonly string[]): void {
  const first = groups[groups.length - 1];
  if (first && slices[0] !== undefined) first.push(document.createTextNode(slices[0]));
  for (let i = 1; i < slices.length; i += 1) {
    groups.push([document.createTextNode(slices[i] ?? "")]);
  }
}

function groupBlockNodes(nodes: readonly Node[], splitText: boolean): Node[][] {
  const groups: Node[][] = [[]];
  for (const node of nodes) {
    if (splitText && node.nodeType === Node.TEXT_NODE) {
      const slices = splitSentences(node.textContent ?? "");
      if (slices.length > 1) {
        pushTextSlices(groups, slices);
        continue;
      }
    }
    groups[groups.length - 1]?.push(node);
  }
  return groups;
}

function wrapBlockSentences(
  block: Element,
  nextId: () => string,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
): void {
  const nodes = [...block.childNodes];
  if (!nodes.length || !block.textContent.trim()) return;
  const groups = groupBlockNodes(nodes, !/^H[1-6]$/i.test(block.tagName));
  const fragment = document.createDocumentFragment();
  for (const group of groups) {
    const hasContent = group.some((n) => (n.textContent ?? "").trim().length > 0);
    const target = hasContent ? createFragmentSpan(nextId(), onActivate) : fragment;
    for (const n of group) target.append(n);
    if (hasContent) fragment.append(target);
  }
  block.replaceChildren(fragment);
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
    if (block.querySelector(NESTED_BLOCK_SELECTOR)) continue;
    wrapBlockSentences(block, nextId, onActivate);
  }
}
