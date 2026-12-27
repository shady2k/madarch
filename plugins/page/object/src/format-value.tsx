import type { ReactElement } from "react";
import type { JsonValue, UiComponentContext, UiInlineContentProps, UiStackProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export function safeText(value: JsonValue): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (value === null) return "—";
  if (Array.isArray(value)) return value.map((v: JsonValue) => safeText(v)).join(", ");
  return t("unavailable");
}

function renderReading(context: UiComponentContext, format: string, source: string): ReactElement {
  if (context.hasReactComponent?.("ui.reading-content")) {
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
): ReactElement {
  const reading = renderReading(context, format, source);
  if (!title || (context.hasReactComponent && !context.hasReactComponent("ui.page-header"))) return reading;
  const PageHeader = context.component("ui.page-header");
  const Stack = context.hasReactComponent?.("ui.stack") ? context.component<UiStackProps>("ui.stack") : undefined;
  if (Stack)
    return (
      <Stack gap={1.5}>
        <PageHeader variant="section" title={title} />
        {reading}
      </Stack>
    );
  return (
    <section className="flex flex-col gap-1.5">
      <PageHeader variant="section" title={title} />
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

function addLabelsFromItem(
  map: Map<string, string>,
  item: { readonly format: string; readonly value: JsonValue },
): void {
  if (item.format !== "label-list" || typeof item.value !== "string") return;
  for (const row of parseJsonArray(item.value) ?? []) {
    const id = stringField(row, "id");
    const label = stringField(row, "label").trim();
    if (id && label) map.set(id, label);
  }
}

export function extractLabelMap(
  items: readonly { readonly format: string; readonly value: JsonValue }[],
): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const item of items) addLabelsFromItem(map, item);
  return map;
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

function stepRoute(row: Record<string, unknown>, labelMap?: ReadonlyMap<string, string>): string {
  const fromRaw = stringField(row, "from");
  const toRaw = stringField(row, "to");
  if (!fromRaw || !toRaw) return "";
  const from = labelMap?.get(fromRaw) ?? fromRaw;
  const to = labelMap?.get(toRaw) ?? toRaw;
  return ` *(${escapeMdText(from)} → ${escapeMdText(to)})*`;
}

function formatStepLine(row: Record<string, unknown>, index: number, labelMap?: ReadonlyMap<string, string>): string[] {
  const label = escapeMdText(stringField(row, "label"));
  if (!label) return [];
  const note = escapeMdText(stringField(row, "note"));
  return [`${String(index + 1)}. ${label}${stepRoute(row, labelMap)}${note ? ` — ${note}` : ""}`];
}

function formatStepListMarkdown(source: string, labelMap?: ReadonlyMap<string, string>): string | undefined {
  const rows = parseJsonArray(source);
  if (!rows?.length) return undefined;
  const sorted = [...rows].sort((a, b) => stepOrder(a) - stepOrder(b));
  const lines = sorted.flatMap((row, idx) => formatStepLine(row, idx, labelMap));
  return lines.length ? lines.join("\n") : undefined;
}

function renderListValue(
  context: UiComponentContext,
  format: string,
  source: string,
  title: string | undefined,
  labelMap?: ReadonlyMap<string, string>,
): ReactElement {
  const md = format === "label-list" ? formatLabelListMarkdown(source) : formatStepListMarkdown(source, labelMap);
  return renderMarkdown(context, "markdown", md ?? source, title);
}

function renderEmbeddedValue(
  context: UiComponentContext,
  format: "mermaid" | "sequence",
  source: string,
  title: string | undefined,
  strict: boolean | undefined,
  onMissingComponent?: (reason: string) => void,
): ReactElement {
  const componentId = format === "mermaid" ? "ui.diagram-frame" : "ui.sequence-view";
  if (!checkComponent(context, componentId, strict, onMissingComponent)) {
    return <p className="m-0 text-small text-muted">{source}</p>;
  }
  const Comp = context.component(componentId);
  return format === "mermaid" ? (
    <Comp title={title ?? t("body")} format={format} source={source} />
  ) : (
    <Comp source={source} />
  );
}

export function FormatValue({
  context,
  format,
  value,
  title,
  strict,
  labelMap,
  onMissingComponent,
}: {
  readonly context: UiComponentContext;
  readonly format: string;
  readonly value: JsonValue;
  readonly title?: string;
  readonly strict?: boolean;
  readonly labelMap?: ReadonlyMap<string, string>;
  readonly onMissingComponent?: (reason: string) => void;
}): ReactElement {
  const source = typeof value === "string" ? value : safeText(value);
  if (format === "mermaid" || format === "sequence") {
    return renderEmbeddedValue(context, format, source, title, strict, onMissingComponent);
  }
  if (format === "label-list" || format === "step-list") {
    return renderListValue(context, format, source, title, labelMap);
  }
  if (format === "markdown") return renderMarkdown(context, format, source, title);
  return renderReading(context, format, source);
}
