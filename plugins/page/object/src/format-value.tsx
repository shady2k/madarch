import type { ReactElement, ReactNode } from "react";
import type {
  JsonValue,
  UiButtonProps,
  UiComponentContext,
  UiInlineContentProps,
  UiDefinitionListProps,
  UiStackProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function safeText(value: JsonValue): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "—";
  if (Array.isArray(value)) return value.map((v: JsonValue) => safeText(v)).join(", ");
  return t("unavailable");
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
): ReactElement {
  const componentId = format === "sequence" ? "ui.sequence-view" : "ui.diagram-frame";
  if (!checkComponent(context, componentId, strict, onMissingComponent)) {
    return <p className="m-0 text-small text-muted">{source}</p>;
  }
  const Comp = context.component(componentId);
  return format !== "sequence" ? (
    <Comp title={title ?? t("body")} format={format} source={source} />
  ) : (
    <Comp source={source} />
  );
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

function recordCell(value: unknown): string {
  if (typeof value === "boolean") return t(value ? "record-yes" : "record-no");
  if (Array.isArray(value)) return (value as unknown[]).map(recordCell).filter(Boolean).join(", ");
  if (typeof value === "string" || typeof value === "number") return String(value);
  return "";
}
function recordRows(value: JsonValue): Record<string, string>[] {
  const rows: readonly unknown[] = Array.isArray(value) ? value : [];
  return rows.flatMap((row) =>
    row && typeof row === "object" && !Array.isArray(row)
      ? [Object.fromEntries(Object.entries(row).map(([key, val]) => [key, recordCell(val)]))]
      : [],
  );
}
function renderRecordList(
  context: UiComponentContext,
  value: JsonValue,
  title?: string,
  columnLabel?: (key: string) => string,
): ReactElement {
  const rows = recordRows(value);
  const DefinitionList = context.component<UiDefinitionListProps>("ui.definition-list");
  const Header = context.component("ui.page-header");
  const Stack = context.component<UiStackProps>("ui.stack");
  return (
    <Stack gap={1.5}>
      {title ? <Header variant="section" title={title} /> : null}
      {rows.map((row, index) => (
        <DefinitionList
          key={index}
          variant="compact"
          items={Object.entries(row)
            .filter(([, val]) => val !== "")
            .map(([key, val]) => ({ id: key, label: columnLabel?.(key) ?? key, value: val }))}
        />
      ))}
    </Stack>
  );
}

const isRecordList = (format: string, context: UiComponentContext) =>
  format === "record-list" && context.hasReactComponent?.("ui.definition-list");

export function FormatValue({
  context,
  format,
  value,
  title,
  titleAction,
  strict,
  onMissingComponent,
  onStep,
  activeStep,
  sequenceParticipants,
  columnLabel,
}: {
  readonly context: UiComponentContext;
  readonly format: string;
  readonly value: JsonValue;
  readonly title?: string;
  readonly titleAction?: ReactNode;
  readonly strict?: boolean;
  readonly onStep?: ((id: string, order: number) => void) | undefined;
  readonly activeStep?: string | undefined;
  readonly columnLabel?: (key: string) => string;
  readonly sequenceParticipants?: JsonValue | undefined;
  readonly onMissingComponent?: (reason: string) => void;
}): ReactElement {
  if (isRecordList(format, context)) return renderRecordList(context, value, title, columnLabel);
  const source = typeof value === "string" ? value : safeText(value);
  if (isEmbeddedFormat(format)) {
    return renderEmbeddedValue(context, format, source, title, strict, onMissingComponent);
  }
  if (format === "label-list" || format === "step-list") {
    const list = renderListValue(context, format, source, title, onStep, activeStep, titleAction);
    return sequenceList(context, list, sequenceParticipants, source);
  }
  return renderMarkdown(context, format, source, title, titleAction);
}

function stepText(row: Record<string, unknown>): string {
  const label = stringField(row, "label");
  const note = stringField(row, "note");
  return note ? `${label} — ${note}` : label;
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
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <ol data-slot="record-steps">
      {[...rows]
        .sort((a, b) => stepOrder(a) - stepOrder(b))
        .map((row, index) => {
          const id = stringField(row, "id");
          const text = stepText(row);
          return (
            <li key={id || index}>
              {id ? (
                <Button
                  variant="ghost"
                  aria-current={id === activeStep ? "step" : false}
                  onClick={() => {
                    onStep(id, index + 1);
                  }}
                >
                  {text}
                </Button>
              ) : (
                text
              )}
            </li>
          );
        })}
    </ol>
  );
}
