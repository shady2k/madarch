import { createElement, type ReactElement, type ReactNode } from "react";
import { cn, type UiInlineContentProps, type UiReactComponentProps } from "@madarch/contract-ui";

const INLINE_TOKEN = /(`[^`\n]+`|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*|_[^_\n]+_)/g;
const TAG = { code: "code", strong: "strong", em: "em" } as const;
const PART_CLASS = { code: "ui-inline-code font-mono text-code", strong: "font-semibold", em: "italic" } as const;

type InlineKind = keyof typeof TAG;
type InlinePart =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: InlineKind; readonly value: string };

function wrapped(part: string, marker: string): boolean {
  return part.length > marker.length * 2 && part.startsWith(marker) && part.endsWith(marker);
}

function classifyPart(part: string): InlinePart {
  if (wrapped(part, "`")) return { kind: "code", value: part.slice(1, -1) };
  if (wrapped(part, "**")) return { kind: "strong", value: part.slice(2, -2) };
  if (wrapped(part, "__")) return { kind: "strong", value: part.slice(2, -2) };
  if (wrapped(part, "*")) return { kind: "em", value: part.slice(1, -1) };
  if (wrapped(part, "_")) return { kind: "em", value: part.slice(1, -1) };
  return { kind: "text", value: part };
}

function renderPart(part: InlinePart, index: number): ReactNode {
  if (part.kind === "text") return part.value;
  return createElement(TAG[part.kind], { key: index, className: PART_CLASS[part.kind] }, part.value);
}

function inlineParts(source: string): ReactNode[] {
  return source
    .split(INLINE_TOKEN)
    .filter((part) => part.length > 0)
    .map((part, index) => renderPart(classifyPart(part), index));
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
