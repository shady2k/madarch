import { createElement, type ReactElement, type ReactNode } from "react";
import { Lexer } from "marked";
import { cn, type UiInlineContentProps, type UiReactComponentProps } from "@madarch/contract-ui";

const PART_CLASS = { code: "ui-inline-code font-mono text-code", strong: "font-semibold", em: "italic" } as const;

type MarkdownToken = {
  readonly type: string;
  readonly raw: string;
  readonly text?: string;
  readonly tokens?: readonly MarkdownToken[];
};

function tokenNodes(tokens: readonly MarkdownToken[], keyPrefix: string): ReactNode[] {
  return tokens.map((token, index) => renderToken(token, `${keyPrefix}-${String(index)}`));
}

function childNodes(token: MarkdownToken, key: string): ReactNode {
  if (token.tokens !== undefined) return tokenNodes(token.tokens, key);
  return token.text ?? token.raw;
}

function renderToken(token: MarkdownToken, key: string): ReactNode {
  if (token.type === "codespan") return createElement("code", { key, className: PART_CLASS.code }, token.text ?? "");
  if (token.type === "strong")
    return createElement("strong", { key, className: PART_CLASS.strong }, childNodes(token, key));
  if (token.type === "em") return createElement("em", { key, className: PART_CLASS.em }, childNodes(token, key));
  return childNodes(token, key);
}

function inlineParts(source: string): ReactNode[] {
  return tokenNodes(Lexer.lexInline(source, { gfm: false }), "inline");
}

function contentOf(raw: UiInlineContentProps): string | undefined {
  return raw.source ?? raw.text;
}

function bodyOf(raw: UiInlineContentProps, content: string | undefined): ReactNode {
  if (raw.children != null) return raw.children as ReactNode;
  return typeof content === "string" ? inlineParts(content) : null;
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
  const { source: _0, text: _1, inline: _2, as: _3, size: _4, className: _5, children: _6, ...rest } = raw;
  void [_0, _1, _2, _3, _4, _5, _6];
  return rest;
}

export default function InlineContentComponent({
  context,
  props,
}: UiReactComponentProps<UiInlineContentProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiInlineContentProps;
  const classes = cn("ui-inline-content", sizeClass(raw.size), raw.className);
  return createElement(tagOf(raw), { ...domProps(raw), className: classes }, bodyOf(raw, contentOf(raw)));
}
