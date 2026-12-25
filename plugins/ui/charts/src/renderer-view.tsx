import { useEffect, useRef, type ReactElement } from "react";
import type { UiComponentContext } from "@madarch/contract-ui";

export function hasChartRenderer(context: UiComponentContext): boolean {
  return context.rendererFormats?.has("chart") === true;
}
export function RenderedChart({
  context,
  source,
  label,
}: {
  readonly context: UiComponentContext;
  readonly source: string;
  readonly label: string;
}): ReactElement | null {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = hasChartRenderer(context);
  const renderBlock = context.renderBlock;
  useEffect(() => {
    if (!enabled || !ref.current) return;
    ref.current.replaceChildren(renderBlock("chart", source));
  }, [enabled, renderBlock, source]);
  if (!enabled) return null;
  return <div ref={ref} className="min-w-0" data-part="chart-figure" data-chart-label={label} />;
}
