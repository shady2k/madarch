import type { ReactElement } from "react";
import type { UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { normalizeKind, parseRows, resolveMax, strProp } from "./parse.ts";
import { ChartBody } from "./rows.tsx";
import { ChartEmpty, ChartShell } from "./frame.tsx";
import { CalendarChart, HeatmapChart } from "./charts-heat.tsx";
import { SparklineChart } from "./charts-spark.tsx";
import { TreeChart } from "./charts-tree.tsx";
import { FactChart } from "./fact.tsx";
import type { ParseValue } from "./parse.ts";

type Drawer = (context: UiComponentContext, props: Readonly<Record<string, unknown>>) => ReactElement;
const SPECIAL: Readonly<Record<string, Drawer>> = {
  fact: (context, props) => <FactChart context={context} props={props} />,
  calendar: (context, props) => <CalendarChart context={context} props={props} />,
  activity: (context, props) => <CalendarChart context={context} props={props} />,
  heatmap: (context, props) => <HeatmapChart context={context} props={props} />,
  sparkline: (context, props) => <SparklineChart context={context} props={props} />,
  sunburst: (context, props) => <TreeChart context={context} props={props} kind="sunburst" />,
  treemap: (context, props) => <TreeChart context={context} props={props} kind="treemap" />,
};
export default function ChartsComponent({ context, props }: UiReactComponentProps): ReactElement {
  const input = props ?? context.props ?? {};
  const kind = normalizeKind(strProp(input, "kind", "bar"));
  const special = SPECIAL[kind];
  if (special) return special(context, input);
  const title = strProp(input, "title", t("chart"));
  const rows = parseRows((input.rows ?? input.items ?? context.data) as ParseValue);
  return (
    <ChartShell>
      {rows.length ? (
        <ChartBody kind={kind} title={title} rows={rows} max={resolveMax(input.max as ParseValue, rows)} />
      ) : (
        <ChartEmpty title={title} note={t("no-chart-data-available")} />
      )}
    </ChartShell>
  );
}
