import { createElement, type ReactElement, type ReactNode } from "react";
import { Lexer } from "marked";
import {
  cn,
  type UiButtonProps,
  type UiComponentContext,
  type UiInlineContentProps,
  type UiInlineMention,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

const PART_CLASS = {
  code: "ui-inline-code font-mono text-code",
  strong: "font-semibold",
  em: "italic",
  mention: "ep-mention inline p-0 text-inherit underline decoration-dotted underline-offset-[3px]",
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
  !best || cand.index < best.index || (cand.index === best.index && cand.mention.surface.length > best.mention.surface.length);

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

function pushMentionSegment(out: ReactNode[], text: string, cursor: number, hit: MentionHit, keyPrefix: string, state: MentionState) {
  if (hit.index > cursor) out.push(text.slice(cursor, hit.index));
  state.used.add(hit.mentionIndex);
  out.push(renderMentionNode(state, hit.mention, hit.mention.surface, `${keyPrefix}:m:${String(hit.mentionIndex)}:${String(hit.index)}`));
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

function tokenNodes(tokens: readonly MarkdownToken[], keyPrefix: string, state?: MentionState): ReactNode[] {
  return tokens.map((token, index) => renderToken(token, `${keyPrefix}-${String(index)}`, state));
}

function childNodes(token: MarkdownToken, key: string, state?: MentionState): ReactNode {
  if (token.tokens !== undefined) return tokenNodes(token.tokens, key, state);
  return splitTextWithMentions(token.text ?? token.raw, key, state);
}

function renderToken(token: MarkdownToken, key: string, state?: MentionState): ReactNode {
  if (token.type === "codespan") return createElement("code", { key, className: PART_CLASS.code }, token.text ?? "");
  if (token.type === "strong")
    return createElement("strong", { key, className: PART_CLASS.strong }, childNodes(token, key, state));
  if (token.type === "em") return createElement("em", { key, className: PART_CLASS.em }, childNodes(token, key, state));
  return childNodes(token, key, state);
}

function inlineParts(source: string, state?: MentionState): ReactNode[] {
  return tokenNodes(Lexer.lexInline(source, { gfm: false }), "inline", state);
}

function contentOf(raw: UiInlineContentProps): string | undefined {
  return raw.source ?? raw.text;
}

function bodyOf(raw: UiInlineContentProps, content: string | undefined, state?: MentionState): ReactNode {
  if (raw.children != null) return raw.children as ReactNode;
  return typeof content === "string" ? inlineParts(content, state) : null;
}

function tagOf(raw: UiInlineContentProps): "span" | "p" | "div" {
  if (raw.as !== undefined) return raw.as;
  return raw.inline === false ? "p" : "span";
}

function sizeClass(size: UiInlineContentProps["size"]): string {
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
    ...rest
  } = raw;
  void [_0, _1, _2, _3, _4, _5, _6, _7, _8];
  return rest;
}

export default function InlineContentComponent({
  context,
  props,
}: UiReactComponentProps<UiInlineContentProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiInlineContentProps;
  const state = raw.mentions?.length
    ? { context, mentions: raw.mentions, onMentionClick: raw.onMentionClick, counts: new Map(), used: new Set<number>() }
    : undefined;
  const classes = cn("ui-inline-content", sizeClass(raw.size), raw.className);
  return createElement(tagOf(raw), { ...domProps(raw), className: classes }, bodyOf(raw, contentOf(raw), state));
}
