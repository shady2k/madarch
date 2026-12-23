import type { ReactElement } from "react";
import type { JsonValue, UiComponentContext } from "@madarch/contract-ui";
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
  return <p className="m-0 whitespace-pre-wrap text-body text-ink">{source}</p>;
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
  if (format === "mermaid") {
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
  return renderReading(context, format, source);
}
