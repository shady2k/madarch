export interface ChartRow {
  readonly label: string;
  readonly value: number;
}
export interface ChartNode {
  readonly label: string;
  readonly value?: number;
  readonly children?: readonly ChartNode[];
}
export interface ChartMatrix {
  readonly rows: readonly string[];
  readonly cols: readonly string[];
  readonly values: readonly (readonly number[])[];
}
export interface ChartDay {
  readonly date: string;
  readonly count: number;
}
export type ChartKind =
  | "bar"
  | "progress"
  | "stacked"
  | "calendar"
  | "activity"
  | "heatmap"
  | "sparkline"
  | "sunburst"
  | "treemap"
  | "fact";
