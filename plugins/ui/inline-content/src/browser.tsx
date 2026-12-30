import { createElement, type ReactElement, type ReactNode } from "react";
import { Lexer } from "marked";
import {
  cn,
  splitSentenceRanges,
  type UiButtonProps,
  type UiComponentContext,
  type UiInlineContentProps,
  type UiInlineMention,
  type UiReactComponentProps,
  type UiRenderOptions,
} from "@madarch/contract-ui";

const PART_CLASS = {
  code: "ui-inline-code font-mono text-code",
  strong: "font-semibold",
  em: "italic",
  mention: "ep-mention inline p-0 text-inherit underline decoration-dotted underline-offset-[3px]",
  fragment:
    "ui-fragment-hit cursor-pointer rounded-[var(--radius-control)] transition-colors hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink data-[current=fragment]:bg-[var(--surface-hover)] data-[current=fragment]:underline data-[current=fragment]:decoration-dotted data-[current=fragment]:underline-offset-[3px]",
} as const;

type MarkdownToken = {
  readonly type: string;
  readonly raw: string;
  readonly text?: string;
  readonly tokens?: readonly MarkdownToken[];
};

type MentionState = {
  readonly context: UiComponentContext;
  readonly mentions: readonly UiInlineMention[];
  readonly onMentionClick?: ((mention: UiInlineMention) => void) | undefined;
  readonly counts: Map<string, number>;
  readonly used: Set<number>;
};

const stopEvt = (ev: unknown) => {
  if (ev && typeof ev === "object" && "stopPropagation" in ev) {
    const fn = (ev as { stopPropagation?: unknown }).stopPropagation;
    if (typeof fn === "function") (fn as () => void).call(ev);
  }
};

function renderMentionNode(state: MentionState, mention: UiInlineMention, surface: string, key: string): ReactNode {
  const onClick = (ev: unknown) => {
    stopEvt(ev);
    state.onMentionClick?.(mention);
  };
  const shared = {
    href: mention.href,
    "data-mention": mention.entityKind,
    "data-target": mention.id,
    ...(mention.occurrence !== undefined ? { "data-occurrence": String(mention.occurrence) } : {}),
    title: mention.label,
    className: PART_CLASS.mention,
    onClick,
  };
  if (state.context.hasReactComponent?.("ui.button") !== false) {
    const Button = state.context.component<UiButtonProps>("ui.button");
    return createElement(Button, { ...shared, key, variant: "link", size: "content" }, surface);
  }
  return createElement("a", { ...shared, key }, surface);
}

type MentionHit = { index: number; mentionIndex: number; mention: UiInlineMention; occ: number };

const occAt = (text: string, idx: number, surface: string, counts: ReadonlyMap<string, number>): number =>
  (counts.get(surface) ?? 0) + (text.slice(0, idx).split(surface).length - 1);

function matchMentionAt(text: string, from: number, state: MentionState, i: number): MentionHit | undefined {
  const mention = state.used.has(i) ? undefined : state.mentions[i];
  const idx = mention?.surface ? text.indexOf(mention.surface, from) : -1;
  if (!mention || idx < 0) return undefined;
  const occ = occAt(text, idx, mention.surface, state.counts);
  return occ === (mention.occurrence ?? 0) ? { index: idx, mentionIndex: i, mention, occ } : undefined;
}

const isBetterHit = (cand: MentionHit, best: MentionHit | undefined): boolean =>
  !best ||
  cand.index < best.index ||
  (cand.index === best.index && cand.mention.surface.length > best.mention.surface.length);

function pickMentionHit(text: string, from: number, state: MentionState): MentionHit | undefined {
  let best: MentionHit | undefined;
  for (let i = 0; i < state.mentions.length; i += 1) {
    const cand = matchMentionAt(text, from, state, i);
    if (cand && isBetterHit(cand, best)) best = cand;
  }
  return best;
}

function advanceSurfaceCounts(text: string, state: MentionState): void {
  const seen = new Set(state.mentions.map((m) => m.surface).filter(Boolean));
  for (const surface of seen) {
    const delta = text.split(surface).length - 1;
    if (delta > 0) state.counts.set(surface, (state.counts.get(surface) ?? 0) + delta);
  }
}

function pushMentionSegment(
  out: ReactNode[],
  text: string,
  cursor: number,
  hit: MentionHit,
  keyPrefix: string,
  state: MentionState,
) {
  if (hit.index > cursor) out.push(text.slice(cursor, hit.index));
  state.used.add(hit.mentionIndex);
  out.push(
    renderMentionNode(
      state,
      hit.mention,
      hit.mention.surface,
      `${keyPrefix}:m:${String(hit.mentionIndex)}:${String(hit.index)}`,
    ),
  );
  return hit.index + hit.mention.surface.length;
}

function splitTextWithMentions(text: string, keyPrefix: string, state: MentionState | undefined): ReactNode {
  if (!state?.mentions.length || !text) return text;
  const out: ReactNode[] = [];
  let cursor = 0;
  for (let hit = pickMentionHit(text, cursor, state); hit; hit = pickMentionHit(text, cursor, state)) {
    cursor = pushMentionSegment(out, text, cursor, hit, keyPrefix, state);
  }
  if (cursor < text.length) out.push(text.slice(cursor));
  advanceSurfaceCounts(text, state);
  return out.length === 1 ? out[0] : out;
}

function tokenText(token: MarkdownToken): string {
  if (token.tokens !== undefined) return token.tokens.map(tokenText).join("");
  return token.text ?? token.raw;
}

function tokenNodes(tokens: readonly MarkdownToken[], keyPrefix: string, state?: MentionState): ReactNode[] {
  return tokens.map((token, index) => renderToken(token, `${keyPrefix}-${String(index)}`, state));
}

function childNodes(token: MarkdownToken, key: string, state?: MentionState): ReactNode {
  if (token.tokens !== undefined) return tokenNodes(token.tokens, key, state);
  return splitTextWithMentions(token.text ?? token.raw, key, state);
}

const TAG_BY_TYPE: Readonly<Record<string, { readonly tag: string; readonly className?: string }>> = {
  strong: { tag: "strong", className: PART_CLASS.strong },
  em: { tag: "em", className: PART_CLASS.em },
  del: { tag: "del" },
};

function leafText(token: MarkdownToken): string | undefined {
  if (token.type === "escape") return token.text ?? token.raw.slice(1);
  if (token.type === "br") return " ";
  if (token.type === "image") return token.text ?? "";
  return undefined;
}

function renderToken(token: MarkdownToken, key: string, state?: MentionState): ReactNode {
  const leaf = leafText(token);
  if (leaf !== undefined) return leaf;
  if (token.type === "codespan") return createElement("code", { key, className: PART_CLASS.code }, token.text ?? "");
  const spec = TAG_BY_TYPE[token.type];
  if (spec) return createElement(spec.tag, { key, className: spec.className }, childNodes(token, key, state));
  return childNodes(token, key, state);
}

function stripLeadingHeading(source: string): string {
  return source.replace(/^(?:#{1,6}\s+)/gm, "");
}

function inlineParts(source: string, state?: MentionState): ReactNode[] {
  return tokenNodes(Lexer.lexInline(stripLeadingHeading(source), { gfm: true }), "inline", state);
}

function hasTextSelection(): boolean {
  return typeof window !== "undefined" && Boolean(window.getSelection()?.toString().trim());
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return typeof Element !== "undefined" && target instanceof Element && Boolean(target.closest("a, button"));
}

const tokenGroupSpan = (offset: number, end: number, boundaries: readonly number[], len: number): [number, number] => {
  const firstG = boundaries.findIndex((b) => offset < b);
  const lastG = boundaries.findIndex((b) => end <= b);
  return [firstG >= 0 ? firstG : len - 1, lastG >= 0 ? lastG : len - 1];
};

function splitNestedToken(
  token: MarkdownToken,
  children: readonly MarkdownToken[],
  offset: number,
  boundaries: readonly number[],
  groups: MarkdownToken[][],
  span: [number, number],
): void {
  const childGroups: MarkdownToken[][] = groups.map(() => []);
  let childOffset = offset;
  for (const child of children) childOffset = sliceTokenIntoGroups(child, childOffset, boundaries, childGroups);
  for (let g = span[0]; g <= span[1]; g += 1) {
    const slice = childGroups[g];
    if (slice?.length) groups[g]?.push({ ...token, tokens: slice, raw: slice.map((c) => c.raw).join("") });
  }
}

function splitLeafToken(
  token: MarkdownToken,
  offset: number,
  end: number,
  boundaries: readonly number[],
  groups: MarkdownToken[][],
  span: [number, number],
): void {
  const text = token.text ?? token.raw;
  let cursor = offset;
  for (let g = span[0]; g <= span[1]; g += 1) {
    const gStart = g === 0 ? 0 : (boundaries[g - 1] ?? end);
    const gEnd = boundaries[g] ?? Number.POSITIVE_INFINITY;
    const from = Math.max(cursor, gStart);
    const to = Math.min(end, gEnd);
    if (to > from) {
      const piece = text.slice(from - offset, to - offset);
      groups[g]?.push({ ...token, text: piece, raw: piece });
      cursor = to;
    }
  }
}

function sliceTokenIntoGroups(
  token: MarkdownToken,
  offset: number,
  boundaries: readonly number[],
  groups: MarkdownToken[][],
): number {
  const len = tokenText(token).length;
  const end = offset + len;
  const span = tokenGroupSpan(offset, end, boundaries, groups.length);
  if (len === 0 || span[0] === span[1]) {
    groups[span[0]]?.push(token);
    return end;
  }
  if (token.tokens !== undefined) splitNestedToken(token, token.tokens, offset, boundaries, groups, span);
  else splitLeafToken(token, offset, end, boundaries, groups, span);
  return end;
}

function renderFragmentSpan(
  fragId: string,
  text: string,
  children: ReactNode,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
  activeFragmentId: string | undefined,
): ReactElement {
  const isActive = activeFragmentId !== undefined && activeFragmentId === fragId;
  const activate = () => {
    const trimmed = text.trim();
    if (trimmed) onActivate({ type: "fragment", id: fragId, text: trimmed });
  };
  return createElement(
    "span",
    {
      key: fragId,
      role: "button",
      tabIndex: 0,
      "data-fragment-id": fragId,
      "data-current": isActive ? "fragment" : undefined,
      "aria-current": isActive ? "true" : undefined,
      className: PART_CLASS.fragment,
      onClick: (ev: { target: EventTarget | null; stopPropagation: () => void }) => {
        if (isInteractiveTarget(ev.target) || hasTextSelection()) return;
        ev.stopPropagation();
        activate();
      },
      onKeyDown: (ev: {
        key: string;
        target: EventTarget | null;
        preventDefault: () => void;
        stopPropagation: () => void;
      }) => {
        if (isInteractiveTarget(ev.target)) return;
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          ev.stopPropagation();
          activate();
        }
      },
    },
    children,
  );
}

function interactiveInlineParts(
  source: string,
  state: MentionState | undefined,
  onActivate: NonNullable<UiRenderOptions["onActivate"]>,
  activeFragmentId: string | undefined,
): ReactNode[] {
  const tokens = Lexer.lexInline(source, { gfm: false });
  const fullText = tokens.map(tokenText).join("");
  const ranges = splitSentenceRanges(fullText);
  if (!ranges.length) return [];
  const groups: MarkdownToken[][] = ranges.map(() => []);
  const boundaries = ranges.map((r) => r.end);
  let offset = 0;
  for (const token of tokens) offset = sliceTokenIntoGroups(token, offset, boundaries, groups);
  const out: ReactNode[] = [];
  let fragIndex = 0;
  for (let g = 0; g < groups.length; g += 1) {
    const group = groups[g] ?? [];
    const text = group.map(tokenText).join("");
    const nodes = tokenNodes(group, `frag-${String(g)}`, state);
    if (!text.trim()) {
      out.push(...nodes);
      continue;
    }
    const fragId = `s-${String(fragIndex++)}`;
    out.push(renderFragmentSpan(fragId, text, nodes, onActivate, activeFragmentId));
  }
  return out;
}

function contentOf(raw: UiInlineContentProps): string | undefined {
  return raw.source ?? raw.text;
}

function bodyOf(raw: UiInlineContentProps, content: string | undefined, state?: MentionState): ReactNode {
  if (raw.children != null) return raw.children as ReactNode;
  if (typeof content !== "string") return null;
  if (raw.onActivate) return interactiveInlineParts(content, state, raw.onActivate, raw.activeFragmentId);
  return inlineParts(content, state);
}

function tagOf(raw: UiInlineContentProps): "span" | "p" | "div" {
  if (raw.as !== undefined) return raw.as;
  return raw.inline === false ? "p" : "span";
}

function sizeClass(size: UiInlineContentProps["size"]): string {
  if (size === "inherit") return "";
  if (size === "small") return "text-small";
  if (size === "meta") return "text-meta text-muted";
  return "text-body";
}

function domProps(raw: UiInlineContentProps) {
  const {
    source: _0,
    text: _1,
    inline: _2,
    as: _3,
    size: _4,
    className: _5,
    children: _6,
    mentions: _7,
    onMentionClick: _8,
    onActivate: _9,
    activeFragmentId: _10,
    ...rest
  } = raw;
  void [_0, _1, _2, _3, _4, _5, _6, _7, _8, _9, _10];
  return rest;
}

export default function InlineContentComponent({
  context,
  props,
}: UiReactComponentProps<UiInlineContentProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiInlineContentProps;
  const state = raw.mentions?.length
    ? {
        context,
        mentions: raw.mentions,
        onMentionClick: raw.onMentionClick,
        counts: new Map(),
        used: new Set<number>(),
      }
    : undefined;
  const classes = cn("ui-inline-content", sizeClass(raw.size), raw.className);
  return createElement(tagOf(raw), { ...domProps(raw), className: classes }, bodyOf(raw, contentOf(raw), state));
}
