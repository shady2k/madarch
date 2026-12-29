import type { ReactElement, ReactNode } from "react";
import type {
  JsonValue,
  UiButtonProps,
  UiCodeFrameProps,
  UiComponentContext,
  UiInlineContentProps,
  UiDefinitionListProps,
  UiStackProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function isPlainObject(value: unknown): value is Record<string, JsonValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function safeText(value: JsonValue, columnLabel?: (key: string) => string): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "—";
  if (Array.isArray(value)) return value.map((v: JsonValue) => safeText(v, columnLabel)).join(", ");
  const entries = Object.entries(value)
    .filter(([, v]) => v !== null && v !== "")
    .map(([k, v]) => `${columnLabel ? columnLabel(k) : k}: ${safeText(v, columnLabel)}`);
  return entries.length ? entries.join(" · ") : "—";
}

function renderReading(context: UiComponentContext, format: string, source: string): ReactElement {
  if (context.rendererFormats?.has(format) !== false && context.hasReactComponent?.("ui.reading-content")) {
    const ReadingContent = context.component("ui.reading-content");
    return <ReadingContent source={source} format={format} />;
  }
  if (context.hasReactComponent?.("ui.inline-content")) {
    const InlineContent = context.component<UiInlineContentProps>("ui.inline-content");
    return <InlineContent source={source} size="body" as="p" className="whitespace-pre-wrap text-ink" />;
  }
  return <p className="m-0 whitespace-pre-wrap text-body text-ink">{source}</p>;
}

function renderMarkdown(
  context: UiComponentContext,
  format: string,
  source: string,
  title: string | undefined,
  titleAction?: ReactNode,
): ReactElement {
  return withSectionTitle(context, renderReading(context, format, source), title, titleAction);
}

function withSectionTitle(
  context: UiComponentContext,
  reading: ReactElement,
  title: string | undefined,
  titleAction?: ReactNode,
): ReactElement {
  if (!title || (context.hasReactComponent && !context.hasReactComponent("ui.page-header"))) return reading;
  const PageHeader = context.component("ui.page-header");
  const Stack = context.hasReactComponent?.("ui.stack") ? context.component<UiStackProps>("ui.stack") : undefined;
  if (Stack)
    return (
      <Stack gap={1.5}>
        <PageHeader variant="section" title={title} actions={titleAction} />
        {reading}
      </Stack>
    );
  return (
    <section className="flex flex-col gap-1.5">
      <PageHeader variant="section" title={title} actions={titleAction} />
      {reading}
    </section>
  );
}

function checkComponent(
  context: UiComponentContext,
  id: string,
  strict: boolean | undefined,
  onMissing?: (reason: string) => void,
): boolean {
  if (!strict || !context.hasReactComponent || context.hasReactComponent(id)) return true;
  onMissing?.(`missing:${id}`);
  return false;
}

function parseJsonArray(source: string): readonly Record<string, unknown>[] | undefined {
  try {
    const parsed: unknown = JSON.parse(source);
    if (!Array.isArray(parsed)) return undefined;
    return parsed.filter(
      (item): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item),
    );
  } catch {
    return undefined;
  }
}

function stringField(row: Record<string, unknown>, key: string): string {
  const val = row[key];
  return typeof val === "string" ? val : "";
}

function escapeMdText(value: string): string {
  return value.replaceAll("\n", " ").trim();
}

function formatLabelListMarkdown(source: string): string | undefined {
  const rows = parseJsonArray(source);
  if (!rows?.length) return undefined;
  const lines = rows.flatMap((row) => {
    const label = escapeMdText(stringField(row, "label"));
    if (!label) return [];
    const note = escapeMdText(stringField(row, "note"));
    return [note ? `- **${label}** — ${note}` : `- ${label}`];
  });
  return lines.length ? lines.join("\n") : undefined;
}

function stepOrder(row: Record<string, unknown>): number {
  return typeof row["order"] === "number" ? row["order"] : 0;
}

function formatStepLine(row: Record<string, unknown>, index: number): string[] {
  const label = escapeMdText(stringField(row, "label"));
  if (!label) return [];
  const note = escapeMdText(stringField(row, "note"));
  return [`${String(index + 1)}. ${label}${note ? ` — ${note}` : ""}`];
}

function formatStepListMarkdown(source: string): string | undefined {
  const rows = parseJsonArray(source);
  if (!rows?.length) return undefined;
  const sorted = [...rows].sort((a, b) => stepOrder(a) - stepOrder(b));
  const lines = sorted.flatMap((row, idx) => formatStepLine(row, idx));
  return lines.length ? lines.join("\n") : undefined;
}

function renderListValue(
  context: UiComponentContext,
  format: string,
  source: string,
  title: string | undefined,
  onStep?: (id: string, order: number) => void,
  activeStep?: string,
  titleAction?: ReactNode,
): ReactElement {
  if (format === "step-list" && onStep) {
    const rows = parseJsonArray(source);
    if (rows?.length) {
      return withSectionTitle(
        context,
        <SelectableSteps context={context} rows={rows} onStep={onStep} activeStep={activeStep} />,
        title,
      );
    }
  }
  const md = format === "label-list" ? formatLabelListMarkdown(source) : formatStepListMarkdown(source);
  return renderMarkdown(context, "markdown", md ?? source, title, titleAction);
}

const EMBEDDED_FORMATS = ["mermaid", "archify", "likec4", "sequence"] as const;
type EmbeddedFormat = (typeof EMBEDDED_FORMATS)[number];

function isEmbeddedFormat(format: string): format is EmbeddedFormat {
  return EMBEDDED_FORMATS.some((candidate) => candidate === format);
}

function renderEmbeddedValue(
  context: UiComponentContext,
  format: EmbeddedFormat,
  source: string,
  title: string | undefined,
  strict: boolean | undefined,
  onMissingComponent?: (reason: string) => void,
  titleAction?: ReactNode,
): ReactElement {
  const componentId = format === "sequence" ? "ui.sequence-view" : "ui.diagram-frame";
  if (!checkComponent(context, componentId, strict, onMissingComponent)) {
    return withSectionTitle(context, <p className="m-0 text-small text-muted">{source}</p>, title, titleAction);
  }
  const Comp = context.component(componentId);
  const hasSectionHeader =
    Boolean(title) && (!context.hasReactComponent || context.hasReactComponent("ui.page-header"));
  const frame =
    format !== "sequence" ? (
      <Comp title={title ?? t("body")} hideTitle={hasSectionHeader} format={format} source={source} />
    ) : (
      <Comp source={source} />
    );
  return withSectionTitle(context, frame, title, titleAction);
}

function sequenceList(
  context: UiComponentContext,
  list: ReactElement,
  participants: JsonValue | undefined,
  steps: string,
) {
  if (participants === undefined || !context.hasReactComponent?.("ui.sequence-view")) return list;
  const Sequence = context.component("ui.sequence-view");
  return (
    <Sequence participants={participants} steps={steps}>
      {list}
    </Sequence>
  );
}

function recordCell(value: unknown, columnLabel?: (key: string) => string): string {
  if (typeof value === "boolean") return t(value ? "record-yes" : "record-no");
  if (Array.isArray(value))
    return (value as unknown[])
      .map((v) => recordCell(v, columnLabel))
      .filter(Boolean)
      .join(", ");
  if (typeof value === "string" || typeof value === "number") return String(value);
  if (isPlainObject(value)) {
    return Object.entries(value)
      .map(([key, val]) => [key, recordCell(val, columnLabel)] as const)
      .filter(([, text]) => text !== "")
      .map(([key, text]) => `${columnLabel ? columnLabel(key) : key}: ${text}`)
      .join(" · ");
  }
  return "";
}
function recordRows(value: JsonValue, columnLabel?: (key: string) => string): Record<string, string>[] {
  const rows: readonly unknown[] = Array.isArray(value) ? value : isPlainObject(value) ? [value] : [];
  return rows.flatMap((row) =>
    isPlainObject(row)
      ? [Object.fromEntries(Object.entries(row).map(([key, val]) => [key, recordCell(val, columnLabel)]))]
      : [],
  );
}
export function renderRecordList(
  context: UiComponentContext,
  value: JsonValue,
  title?: string,
  columnLabel?: (key: string) => string,
  titleAction?: ReactNode,
): ReactElement {
  const rows = recordRows(value, columnLabel);
  const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
  const Stack = context.hasReactComponent?.("ui.stack") ? context.component<UiStackProps>("ui.stack") : undefined;
  const body = rows.map((row, index) => (
    <DefinitionList
      key={index}
      variant="compact"
      items={Object.entries(row)
        .filter(([, val]) => val !== "")
        .map(([key, val]) => ({ id: key, label: columnLabel?.(key) ?? key, value: val }))}
    />
  ));
  const content = Stack ? <Stack gap={1.5}>{body}</Stack> : <div className="flex flex-col gap-1.5">{body}</div>;
  return withSectionTitle(context, content, title, titleAction);
}

const isRecordValue = (value: JsonValue): boolean =>
  isPlainObject(value) || (Array.isArray(value) && value.length > 0 && value.every(isPlainObject));

const isRecordList = (format: string, value: JsonValue, context: UiComponentContext) =>
  context.hasReactComponent?.("ui.definition-list") === true &&
  (format === "record-list" || (format !== "label-list" && format !== "step-list" && isRecordValue(value)));

interface FormatValueProps {
  readonly context: UiComponentContext;
  readonly format: string;
  readonly value: JsonValue;
  readonly title?: string;
  readonly titleAction?: ReactNode;
  readonly language?: string | undefined;
  readonly strict?: boolean;
  readonly onStep?: ((id: string, order: number) => void) | undefined;
  readonly activeStep?: string | undefined;
  readonly columnLabel?: (key: string) => string;
  readonly sequenceParticipants?: JsonValue | undefined;
  readonly onMissingComponent?: (reason: string) => void;
}

function renderCodeValue(
  context: UiComponentContext,
  source: string,
  title: string | undefined,
  language: string | undefined,
  strict: boolean | undefined,
  onMissingComponent?: (reason: string) => void,
): ReactElement {
  if (
    !checkComponent(context, "ui.code-frame", strict, onMissingComponent) ||
    context.hasReactComponent?.("ui.code-frame") === false
  ) {
    return withSectionTitle(context, renderReading(context, "plain", source), title);
  }
  const CodeFrame = context.component<UiCodeFrameProps>("ui.code-frame");
  return (
    <CodeFrame code={source} title={title ?? t("body")} copy={source} lineNumbers {...(language ? { language } : {})} />
  );
}

export function FormatValue(p: FormatValueProps): ReactElement {
  const { context, format, value, title, titleAction, language, strict, onMissingComponent, columnLabel } = p;
  if (isRecordList(format, value, context)) return renderRecordList(context, value, title, columnLabel, titleAction);
  const source = typeof value === "string" ? value : safeText(value, columnLabel);
  if (format === "code") return renderCodeValue(context, source, title, language, strict, onMissingComponent);
  if (isEmbeddedFormat(format)) {
    return renderEmbeddedValue(context, format, source, title, strict, onMissingComponent, titleAction);
  }
  if (format === "label-list" || format === "step-list") return renderSequenceListValue({ ...p, source });
  return renderMarkdown(context, format, source, title, titleAction);
}

function stepText(row: Record<string, unknown>): string {
  const label = stringField(row, "label");
  const note = stringField(row, "note");
  return note ? `${label} — ${note}` : label;
}

function renderSequenceListValue(p: {
  readonly context: UiComponentContext;
  readonly format: string;
  readonly source: string;
  readonly title?: string | undefined;
  readonly onStep?: ((id: string, order: number) => void) | undefined;
  readonly activeStep?: string | undefined;
  readonly titleAction?: ReactNode;
  readonly sequenceParticipants?: JsonValue | undefined;
}): ReactElement {
  const hasTabs = p.sequenceParticipants !== undefined && p.context.hasReactComponent?.("ui.sequence-view") === true;
  const list = renderListValue(
    p.context,
    p.format,
    p.source,
    hasTabs ? undefined : p.title,
    p.onStep,
    p.activeStep,
    p.titleAction,
  );
  return sequenceList(p.context, list, p.sequenceParticipants, p.source);
}

function hasTextSelection(): boolean {
  return typeof window !== "undefined" && Boolean(window.getSelection()?.toString());
}

interface StepRowProps {
  readonly context: UiComponentContext;
  readonly id: string;
  readonly order: number;
  readonly text: string;
  readonly active: boolean;
  readonly onStep: (id: string, order: number) => void;
}

function StepRow({ context, id, order, text, active, onStep }: StepRowProps): ReactElement {
  const inner = (
    <>
      <span className="record-step-number" aria-hidden="true">
        {String(order)}.
      </span>
      <span className="record-step-text">{text}</span>
    </>
  );
  if (!id)
    return (
      <li>
        <div className="record-step-row">{inner}</div>
      </li>
    );
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <li data-current={active ? "step" : undefined}>
      <Button
        variant="ghost"
        size="content"
        selectable
        className="record-step-row"
        {...(active ? { "aria-current": "step" as const } : {})}
        onClick={() => {
          if (!hasTextSelection()) onStep(id, order);
        }}
      >
        {inner}
      </Button>
    </li>
  );
}

function SelectableSteps({
  context,
  rows,
  onStep,
  activeStep,
}: {
  readonly context: UiComponentContext;
  readonly rows: readonly Record<string, unknown>[];
  readonly onStep: (id: string, order: number) => void;
  readonly activeStep?: string | undefined;
}): ReactElement {
  const sorted = [...rows].sort((a, b) => stepOrder(a) - stepOrder(b));
  return (
    <ol data-slot="record-steps">
      {sorted.map((row, index) => {
        const id = stringField(row, "id");
        return (
          <StepRow
            key={id || index}
            context={context}
            id={id}
            order={index + 1}
            text={stepText(row)}
            active={Boolean(id && id === activeStep)}
            onStep={onStep}
          />
        );
      })}
    </ol>
  );
}
