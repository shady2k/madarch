export type TraceSpan = {
  spanId: string;
  traceId?: string;
  parentSpanId?: string;
  span: string;
  startOffsetMs: number;
  durationMs: number;
  status: "ok" | "error";
  errorType?: string;
  errorCode?: string;
  plugin?: string;
};
export type TraceTreeProps = {
  spans: readonly TraceSpan[];
  complete: boolean;
  startedAt?: string;
  eventHref?: string;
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
