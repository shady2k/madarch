import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiButtonProps,
  type UiCodeFrameLine,
  type UiCodeFrameLineTone,
  type UiCodeFrameProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiSyntaxTokenKind,
  type UiSyntaxTokenProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

type NormalizedLine = {
  readonly text?: string;
  readonly content?: unknown;
  readonly number: number;
  readonly tone?: UiCodeFrameLineTone;
};

const BODY_CLASS =
  "ui-code-frame-body m-0 w-full max-w-full overflow-x-auto p-3 font-mono text-code leading-[var(--fs-code-line)]";

function lineList(value: unknown): readonly (string | UiCodeFrameLine)[] | undefined {
  return Array.isArray(value) ? (value as readonly (string | UiCodeFrameLine)[]) : undefined;
}

function normalizeLine(line: string | UiCodeFrameLine, index: number, start: number): NormalizedLine {
  if (typeof line === "string") return { content: line, number: start + index };
  return { ...line, number: line.number ?? start + index };
}

function normalizeLines(raw: UiCodeFrameProps, start: number): NormalizedLine[] {
  const provided = lineList(raw.lines);
  if (provided !== undefined && provided.length > 0)
    return provided.map((line, index) => normalizeLine(line, index, start));
  const source = raw.code ?? raw.source;
  if (typeof source !== "string") return [];
  return source
    .replace(/\n$/, "")
    .split("\n")
    .map((text, index) => normalizeLine(text, index, start));
}

function lineValue(line: NormalizedLine): ReactNode {
  return (line.content as ReactNode) ?? line.text ?? "";
}

type TokenPart = { readonly kind: UiSyntaxTokenKind; readonly text: string };
const JSON_TOKEN = /("(?:\\.|[^"\\])*")|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|\b(true|false|null)\b/g;

function jsonParts(line: string): readonly TokenPart[] {
  const parts: TokenPart[] = [];
  let cursor = 0;
  JSON_TOKEN.lastIndex = 0;
  for (let match = JSON_TOKEN.exec(line); match; match = JSON_TOKEN.exec(line)) {
    if (match.index > cursor) parts.push({ kind: "plain", text: line.slice(cursor, match.index) });
    const text = match[0];
    const kind: UiSyntaxTokenKind = match[1]
      ? /^\s*:/.test(line.slice(match.index + text.length))
        ? "keyword"
        : "string"
      : match[2]
        ? "number"
        : "keyword";
    parts.push({ kind, text });
    cursor = match.index + text.length;
    if (match.index === JSON_TOKEN.lastIndex) JSON_TOKEN.lastIndex++;
  }
  if (cursor < line.length) parts.push({ kind: "plain", text: line.slice(cursor) });
  return parts;
}

function lineToken(context: UiComponentContext, value: ReactNode, language: string | undefined): ReactNode {
  if (!context.hasReactComponent?.("ui.syntax-token")) return value;
  const SyntaxToken = context.component<UiSyntaxTokenProps>("ui.syntax-token");
  if (typeof value === "string" && (language === "json" || language?.includes("json"))) {
    return jsonParts(value).map((part, index) => (
      <SyntaxToken key={`${String(index)}-${part.kind}`} kind={part.kind}>
        {part.text}
      </SyntaxToken>
    ));
  }
  return <SyntaxToken kind="plain">{value}</SyntaxToken>;
}

function LineNumber({ number }: { readonly number: number }): ReactElement {
  return (
    <span
      aria-hidden="true"
      className="ui-code-frame-number mr-3 inline-block w-8 shrink-0 select-none text-right tabular-nums text-muted"
    >
      {number}
    </span>
  );
}

type LineRowsProps = {
  readonly context: UiComponentContext;
  readonly lines: readonly NormalizedLine[];
  readonly lineNumbers: boolean;
  readonly language?: string | undefined;
  readonly wrap: boolean;
};

function LineRows({ context, lines, lineNumbers, language, wrap }: LineRowsProps): ReactElement {
  const widthClass = wrap ? "w-full min-w-0" : "w-max min-w-full";
  const contentClass = wrap ? "min-w-0 whitespace-pre-wrap break-all pr-1" : "shrink-0 whitespace-pre pr-3";
  return (
    <code className={cn("block", widthClass)}>
      {lines.map((line, index) => (
        <span
          key={`${String(line.number)}-${String(index)}`}
          className={cn("ui-code-frame-line flex min-h-[1.4em] items-baseline", widthClass)}
          data-tone={line.tone ?? "plain"}
        >
          {lineNumbers ? <LineNumber number={line.number} /> : null}
          <span className={cn("ui-code-frame-content", contentClass)}>
            {lineToken(context, lineValue(line), language)}
          </span>
        </span>
      ))}
    </code>
  );
}

function copySource(raw: UiCodeFrameProps): string | undefined {
  const source = raw.code ?? raw.source;
  if (typeof raw.copy === "string") return raw.copy;
  if (raw.copy === true) return source;
  if (raw.copy === undefined && raw.language === "json") return source;
  return undefined;
}
function headerActions(raw: UiCodeFrameProps, context: UiComponentContext): ReactNode {
  const value = copySource(raw);
  const copyButton =
    value !== undefined && context.hasReactComponent?.("ui.button") ? (
      <ButtonCopy context={context} value={value} />
    ) : null;
  const custom = raw.actions as ReactNode | undefined;
  return custom ?? copyButton;
}
function frameHeader(raw: UiCodeFrameProps, context: UiComponentContext): ReactElement | null {
  const label = raw.title ?? raw.language;
  const actions = headerActions(raw, context);
  if (label === undefined && actions === null) return null;
  return (
    <div className="ui-code-frame-header flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
      <span className="ui-code-frame-title min-w-0 truncate font-mono text-meta text-muted">{label}</span>
      {actions !== null ? (
        <div className="ui-code-frame-actions flex shrink-0 items-center gap-1">{actions}</div>
      ) : null}
    </div>
  );
}

function ButtonCopy({
  context,
  value,
}: {
  readonly context: UiComponentContext;
  readonly value: string;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button type="button" variant="ghost" size="sm" copyValue={value}>
      {t("copy")}
    </Button>
  );
}

function frameBody(
  raw: UiCodeFrameProps,
  context: UiComponentContext,
  lines: readonly NormalizedLine[],
  children: ReactNode,
): ReactElement {
  if (lines.length > 0)
    return (
      <pre className={BODY_CLASS}>
        <LineRows
          context={context}
          lines={lines}
          lineNumbers={raw.lineNumbers ?? true}
          language={raw.language}
          wrap={raw.wrap === true}
        />
      </pre>
    );
  return <div className={BODY_CLASS}>{children}</div>;
}

function frameClassName(raw: UiCodeFrameProps): string {
  return cn(
    "ui-code-frame source-view overflow-hidden rounded-[var(--radius-card)] border border-line bg-[var(--surface-code)] text-[var(--code-ink)]",
    raw.className,
  );
}

function domProps(raw: UiCodeFrameProps) {
  const {
    code: _0,
    source: _1,
    lines: _2,
    title: _3,
    language: _4,
    actions: _5,
    lineNumbers: _6,
    startLine: _7,
    copy: _8,
    wrap: _9,
    className: _10,
    children: _11,
    ...rest
  } = raw;
  void [_0, _1, _2, _3, _4, _5, _6, _7, _8, _9, _10, _11];
  return rest;
}

export default function CodeFrameComponent({ context, props }: UiReactComponentProps<UiCodeFrameProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCodeFrameProps;
  const lines = normalizeLines(raw, raw.startLine ?? 1);
  const children = raw.children as ReactNode;
  return (
    <div
      {...domProps(raw)}
      data-language={raw.language}
      data-wrap={raw.wrap ? "true" : undefined}
      className={frameClassName(raw)}
    >
      {frameHeader(raw, context)}
      {frameBody(raw, context, lines, children)}
    </div>
  );
}
