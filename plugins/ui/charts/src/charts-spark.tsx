import type { UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import type { ReactElement } from "react";
import { t } from "./messages.ts";
import { ChartEmpty, ChartShell, ChartTitle } from "./frame.tsx";
import { RenderedChart, hasChartRenderer } from "./renderer-view.tsx";
import { parseValues, strProp } from "./parse.ts";
import type { ParseValue } from "./parse.ts";

function sizeOf(props: UiComponentContext["props"]): { readonly width?: number; readonly height?: number } {
  const width = props?.width;
  const height = props?.height;
  return {
    ...(typeof width === "number" && Number.isFinite(width) ? { width } : {}),
    ...(typeof height === "number" && Number.isFinite(height) ? { height } : {}),
  };
}
export function SparkFigure({
  context,
  title,
  values,
  width,
  height,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly values: readonly number[];
  readonly width?: number;
  readonly height?: number;
}): ReactElement {
  const source = JSON.stringify({
    kind: "sparkline",
    title,
    values,
    ...(width === undefined ? {} : { width }),
    ...(height === undefined ? {} : { height }),
  });
  return (
    <>
      <ChartTitle title={title} />
      <RenderedChart context={context} source={source} label={title} />
      {hasChartRenderer(context) ? null : (
        <p className="m-0 text-meta tabular-nums text-muted" data-part="chart-fallback">
          {values.join(", ")}
        </p>
      )}
    </>
  );
}
export function SparklineChart({ context, props }: UiReactComponentProps): ReactElement {
  const title = strProp(props, "title", t("chart"));
  const values = parseValues((props?.values ?? context.data) as ParseValue);
  if (values.length === 0)
    return (
      <ChartShell>
        <ChartEmpty title={title} note={t("no-chart-data-available")} />
      </ChartShell>
    );
  const size = sizeOf(props);
  return (
    <ChartShell>
      <SparkFigure context={context} title={title} values={values} {...size} />
    </ChartShell>
  );
}
