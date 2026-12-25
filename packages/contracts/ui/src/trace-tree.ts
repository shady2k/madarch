export type TraceSpan = {
  spanId: string;
  parentSpanId?: string;
  span: string;
  startOffsetMs: number;
  durationMs: number;
  status: "ok" | "error";
  errorType?: string;
};
export type TraceTreeProps = {
  spans: readonly TraceSpan[];
  complete: boolean;
  labels: {
    empty: string;
    incomplete: string;
    duration: string;
    self: string;
    share: string;
    error: string;
    operation: string;
    child: string;
  };
};
