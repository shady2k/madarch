import type { JsonValue, UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import type { ReactElement } from "react";
import { t } from "./messages.ts";
import { ChartEmpty, ChartShell, ChartTitle, ListFallback, MissingValues } from "./frame.tsx";
import { RenderedChart, hasChartRenderer } from "./renderer-view.tsx";
import { hasNodeValues, missingLabels, parseNodes, parseRows, rowsToNodes, strProp } from "./parse.ts";
import type { ChartNode } from "./types.ts";

export function TreeFigure({
  context,
  title,
  kind,
  nodes,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly kind: "sunburst" | "treemap";
  readonly nodes: readonly ChartNode[];
}): ReactElement {
  if (!hasNodeValues(nodes)) {
    return <ChartEmpty title={title} note={t("no-chart-data-available")} />;
  }
  const source = JSON.stringify({ kind, title, nodes });
  const entries = nodes.map((node) => ({
    label: node.label,
    ...(node.value === undefined ? {} : { value: String(node.value) }),
  }));
  return (
    <>
      <RenderedChart context={context} source={source} label={title} />
      {hasChartRenderer(context) ? null : <ListFallback entries={entries} />}
      <MissingValues labels={missingLabels(nodes)} />
    </>
  );
}
export function TreeChart({
  context,
  props,
  kind,
}: UiReactComponentProps & { readonly kind: "sunburst" | "treemap" }): ReactElement {
  const title = strProp(props, "title", t("chart"));
  const rawNodes = props?.nodes ?? context.data;
  const nodes =
    rawNodes !== undefined
      ? parseNodes(rawNodes as JsonValue | undefined)
      : rowsToNodes(parseRows((props?.rows ?? context.data) as JsonValue | undefined));
  return (
    <ChartShell>
      <ChartTitle title={title} />
      <TreeFigure context={context} title={title} kind={kind} nodes={nodes} />
    </ChartShell>
  );
}
