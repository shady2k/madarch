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

export function FormatValue({
  context,
  format,
  value,
  title,
  strict,
  onMissingComponent,
}: {
  readonly context: UiComponentContext;
  readonly format: string;
  readonly value: JsonValue;
  readonly title?: string;
  readonly strict?: boolean;
  readonly onMissingComponent?: (reason: string) => void;
}): ReactElement {
  const source = typeof value === "string" ? value : safeText(value);
  if (format === "mermaid" || format === "archify" || format === "likec4") {
    if (!checkComponent(context, "ui.diagram-frame", strict, onMissingComponent)) {
      return <p className="m-0 text-small text-muted">{source}</p>;
    }
    const DiagramFrame = context.component("ui.diagram-frame");
    return <DiagramFrame title={title ?? t("body")} format={format} source={source} />;
  }
  if (format === "sequence") {
    if (!checkComponent(context, "ui.sequence-view", strict, onMissingComponent)) {
      return <p className="m-0 text-small text-muted">{source}</p>;
    }
    const SequenceView = context.component("ui.sequence-view");
    return <SequenceView source={source} />;
  }
  if (format === "markdown") return renderMarkdown(context, format, source, title);
  return renderReading(context, format, source);
}
