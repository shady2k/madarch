import type { ReactElement, ReactNode } from "react";
import {
  cn,
  type UiCodeFrameLine,
  type UiCodeFrameLineTone,
  type UiCodeFrameProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiSyntaxTokenProps,
} from "@madarch/contract-ui";

type NormalizedLine = {
  readonly text?: string;
  readonly content?: unknown;
  readonly number: number;
  readonly tone?: UiCodeFrameLineTone;
};

const BODY_CLASS = "ui-code-frame-body m-0 overflow-x-auto p-3 font-mono text-code leading-[var(--fs-code-line)]";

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

function lineToken(context: UiComponentContext, value: ReactNode): ReactNode {
  if (!context.hasReactComponent?.("ui.syntax-token")) return value;
  const SyntaxToken = context.component<UiSyntaxTokenProps>("ui.syntax-token");
  return <SyntaxToken kind="plain">{value}</SyntaxToken>;
}

function LineRows({
  context,
  lines,
  lineNumbers,
}: {
  readonly context: UiComponentContext;
  readonly lines: readonly NormalizedLine[];
  readonly lineNumbers: boolean;
}): ReactElement {
  return (
    <code>
      {lines.map((line, index) => (
        <span
          key={`${String(line.number)}-${String(index)}`}
          className="ui-code-frame-line flex min-h-[1.4em] items-baseline"
          data-tone={line.tone ?? "plain"}
        >
          {lineNumbers ? (
            <span
              aria-hidden="true"
              className="ui-code-frame-number mr-3 inline-block w-8 shrink-0 select-none text-right tabular-nums text-muted"
            >
              {line.number}
            </span>
          ) : null}
          <span className="ui-code-frame-content min-w-0 whitespace-pre">{lineToken(context, lineValue(line))}</span>
        </span>
      ))}
    </code>
  );
}

function frameHeader(raw: UiCodeFrameProps): ReactElement | null {
  const label = raw.title ?? raw.language;
  const actions = raw.actions ?? null;
  if (label === undefined && actions === null) return null;
  return (
    <div className="ui-code-frame-header flex items-center justify-between gap-2 border-b border-line px-3 py-1.5">
      <span className="ui-code-frame-title min-w-0 truncate font-mono text-meta text-muted">{label}</span>
      {actions !== null ? (
        <div className="ui-code-frame-actions flex shrink-0 items-center gap-1">{actions as ReactNode}</div>
      ) : null}
    </div>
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
        <LineRows context={context} lines={lines} lineNumbers={raw.lineNumbers ?? true} />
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
    className: _8,
    children: _9,
    ...rest
  } = raw;
  void [_0, _1, _2, _3, _4, _5, _6, _7, _8, _9];
  return rest;
}

export default function CodeFrameComponent({ context, props }: UiReactComponentProps<UiCodeFrameProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiCodeFrameProps;
  const lines = normalizeLines(raw, raw.startLine ?? 1);
  const children = raw.children as ReactNode;
  return (
    <div {...domProps(raw)} data-language={raw.language} className={frameClassName(raw)}>
      {frameHeader(raw)}
      {frameBody(raw, context, lines, children)}
    </div>
  );
}
