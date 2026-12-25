import { useState } from "react";
import type { UiButtonProps, UiCodeFrameProps, UiReactComponentProps, UiAlertProps } from "@madarch/contract-ui";

import type { TraceSpan, TraceTreeProps } from "@madarch/contract-ui";

export function selfTime(span: TraceSpan, children: readonly TraceSpan[]): number {
  const start = span.startOffsetMs;
  const stop = start + span.durationMs;
  let end = start;
  let covered = 0;
  for (const child of [...children].sort((a, b) => a.startOffsetMs - b.startOffsetMs)) {
    const next = Math.min(stop, child.startOffsetMs + child.durationMs);
    const from = Math.max(end, child.startOffsetMs);
    if (next > from) {
      covered += next - from;
      end = next;
    }
  }
  return Math.max(0, span.durationMs - covered);
}

type Ordered = { span: TraceSpan; depth: number };
function hierarchy(spans: readonly TraceSpan[]) {
  const byParent = new Map<string | undefined, TraceSpan[]>();
  for (const span of spans) {
    const siblings = byParent.get(span.parentSpanId);
    if (siblings) siblings.push(span);
    else byParent.set(span.parentSpanId, [span]);
  }
  const known = new Set(spans.map((span) => span.spanId));
  const ordered: { span: TraceSpan; depth: number }[] = [];
  const visited = new Set<string>();
  function visit(span: TraceSpan, depth: number) {
    if (visited.has(span.spanId)) return;
    visited.add(span.spanId);
    ordered.push({ span, depth });
    for (const child of [...(byParent.get(span.spanId) ?? [])].sort((a, b) => a.startOffsetMs - b.startOffsetMs))
      visit(child, depth + 1);
  }
  for (const span of spans) if (!span.parentSpanId || !known.has(span.parentSpanId)) visit(span, 0);
  return { ordered, byParent };
}
const ms = (value: number) =>
  new Intl.NumberFormat(undefined, { style: "unit", unit: "millisecond", maximumFractionDigits: 2 }).format(value);
type Pane = Pick<TraceTreeProps, "complete" | "labels"> & {
  context: UiReactComponentProps["context"];
  selected: TraceSpan;
  extent: number;
};
function SpanBar({ span, depth, extent }: Ordered & { extent: number }) {
  const start = extent > 0 ? Math.floor((span.startOffsetMs / extent) * 100) : 0;
  const stop = extent > 0 ? Math.ceil(((span.startOffsetMs + span.durationMs) / extent) * 100) : 0;
  const role = span.status === "error" ? "error" : depth === 0 ? "root" : "child";
  const width = stop - start;
  return (
    <div aria-hidden="true" className="ui-trace-track">
      {stop > start && (
        <>
          <span data-tens={Math.floor(start / 10)} />
          <span data-units={start % 10} />
          <span data-tens={Math.floor(width / 10)} data-role={role} />
          <span data-units={width % 10} data-role={role} />
        </>
      )}
    </div>
  );
}

function TraceLegend({ labels }: Pick<TraceTreeProps, "labels">) {
  return (
    <ul className="flex flex-wrap gap-3 text-muted">
      {(
        [
          ["root", labels.operation],
          ["child", labels.child],
          ["error", labels.error],
        ] as const
      ).map(([role, label]) => (
        <li key={role} className="flex items-center gap-1">
          <span aria-hidden="true" className="ui-trace-swatch" data-role={role} />
          {label}
        </li>
      ))}
    </ul>
  );
}

function Waterfall({
  context,
  selected,
  extent,
  complete,
  labels,
  ordered,
  select,
}: Pane & { ordered: readonly Ordered[]; select: (id: string) => void }) {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="min-w-0 space-y-2">
      {!complete && <Alert>{labels.incomplete}</Alert>}
      <TraceLegend labels={labels} />
      {ordered.map(({ span, depth }) => (
        <div key={span.spanId} className="min-w-0 rounded border border-line p-2">
          <Button
            variant={span.spanId === selected.spanId ? "outline" : "ghost"}
            onClick={() => {
              select(span.spanId);
            }}
          >
            {depth > 0 && `${String(depth)} · `}
            {span.span} · {ms(span.durationMs)}
            {span.status === "error" && ` · ${labels.error}`}
          </Button>
          <SpanBar span={span} depth={depth} extent={extent} />
        </div>
      ))}
    </div>
  );
}
function Inspector({
  context,
  selected,
  extent,
  complete,
  labels,
  children,
}: Pane & { children: readonly TraceSpan[] }) {
  const Code = context.component<UiCodeFrameProps>("ui.code-frame");
  return (
    <div className="min-w-0 space-y-2">
      <h2>{selected.span}</h2>
      <dl className="grid grid-cols-2 gap-2">
        <div>
          <dt>{labels.duration}</dt>
          <dd>{ms(selected.durationMs)}</dd>
        </div>
        <div>
          <dt>{labels.self}</dt>
          <dd>{complete ? ms(selfTime(selected, children)) : "—"}</dd>
        </div>
        <div>
          <dt>{labels.share}</dt>
          <dd>{complete && extent > 0 ? `${String(Math.round((selected.durationMs / extent) * 100))}%` : "—"}</dd>
        </div>
        <div>
          <dt>{labels.error}</dt>
          <dd>{selected.errorType ?? (selected.status === "error" ? labels.error : "—")}</dd>
        </div>
      </dl>
      <Code title="json · span.end" language="json" code={JSON.stringify(selected, null, 2)} />
    </div>
  );
}
const defaultSpan = (ordered: readonly Ordered[], spans: readonly TraceSpan[]) => ordered[0]?.span ?? spans[0];
export default function TraceTree({ context, props }: UiReactComponentProps<TraceTreeProps>) {
  const [selectedId, select] = useState<string>();
  const Alert = context.component<UiAlertProps>("ui.alert");
  if (!props?.spans.length) return <Alert>{props?.labels.empty}</Alert>;
  const { spans, complete, labels } = props;
  const { ordered, byParent } = hierarchy(spans);
  const selected = spans.find(({ spanId }) => spanId === selectedId) ?? defaultSpan(ordered, spans);
  if (!selected) return <Alert>{labels.empty}</Alert>;
  const extent = Math.max(...spans.map((span) => span.startOffsetMs + span.durationMs));
  const pane = { context, selected, extent, complete, labels };
  return (
    <section className="grid min-w-0 gap-4 lg:grid-cols-2">
      <Waterfall {...pane} ordered={ordered} select={select} />
      <Inspector {...pane} children={byParent.get(selected.spanId) ?? []} />
    </section>
  );
}
