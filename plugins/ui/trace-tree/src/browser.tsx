import { useState, type ReactNode } from "react";
import { localization } from "@madarch/contract-i18n";
import {
  type TraceSpan,
  type TraceTreeProps,
  type UiAlertProps,
  type UiBadgeProps,
  type UiButtonProps,
  type UiCodeFrameProps,
  type UiComponentType,
  type UiCopyKeyProps,
  type UiDefinitionListProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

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
  const ordered: Ordered[] = [];
  const visited = new Set<string>();
  function visit(span: TraceSpan, depth: number) {
    if (visited.has(span.spanId)) return;
    visited.add(span.spanId);
    ordered.push({ span, depth });
    for (const child of [...(byParent.get(span.spanId) ?? [])].sort((a, b) => a.startOffsetMs - b.startOffsetMs))
      visit(child, depth + 1);
  }
  for (const span of spans) if (!span.parentSpanId || !known.has(span.parentSpanId)) visit(span, 0);
  return { ordered, byParent, byId: new Map(spans.map((span) => [span.spanId, span])) };
}
const roundMs = (value: number) => Math.round(value * 100) / 100;
const ms = (value: number) =>
  new Intl.NumberFormat(localization()?.language(), {
    style: "unit",
    unit: "millisecond",
    maximumFractionDigits: 2,
  }).format(value);
const precise = (iso: string | undefined) => {
  if (!iso) return undefined;
  const moment = Date.parse(iso);
  return Number.isFinite(moment)
    ? new Intl.DateTimeFormat(localization()?.language() || undefined, {
        day: "2-digit",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        fractionalSecondDigits: 3,
      }).format(moment)
    : iso;
};
const DEPTH_PAD = ["pl-0", "pl-3", "pl-6", "pl-9", "pl-12", "pl-15"];
const padFor = (depth: number) => DEPTH_PAD[Math.min(depth, DEPTH_PAD.length - 1)] ?? "";
const layerOf = (depth: number) => String(Math.min(depth, 4));
function barGeometry(span: TraceSpan, depth: number, extent: number) {
  const start = extent > 0 ? Math.floor((span.startOffsetMs / extent) * 100) : 0;
  const stop = extent > 0 ? Math.ceil(((span.startOffsetMs + span.durationMs) / extent) * 100) : 0;
  const error = span.status === "error";
  const role = error ? "error" : depth === 0 ? "root" : "child";
  return { start, width: stop - start, error, role };
}
function SpanBar({ span, depth, extent }: Ordered & { extent: number }) {
  const { start, width, error, role } = barGeometry(span, depth, extent);
  const layer = !error && depth > 0 ? { "data-layer": layerOf(depth) } : {};
  return (
    <div
      aria-hidden="true"
      className="ui-trace-track h-2 min-w-20 flex-1 overflow-hidden rounded-[var(--radius-pill)] bg-[var(--surface-soft)]"
    >
      {width > 0 && (
        <>
          <span data-tens={Math.floor(start / 10)} />
          <span data-units={start % 10} />
          <span data-tens={Math.floor(width / 10)} data-role={role} {...layer} />
          <span data-units={width % 10} data-role={role} {...layer} />
        </>
      )}
    </div>
  );
}

function TraceLegend({ labels }: Pick<TraceTreeProps, "labels">) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-3 p-0 text-meta text-muted">
      {(
        [
          ["root", labels.operation],
          ["child", labels.child],
          ["error", labels.error],
        ] as const
      ).map(([role, label]) => (
        <li key={role} className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className="ui-trace-swatch rounded-[2px]"
            data-role={role}
            {...(role === "child" ? { "data-layer": "1" } : {})}
          />
          {label}
        </li>
      ))}
    </ul>
  );
}

type Pane = {
  context: UiReactComponentProps["context"];
  complete: TraceTreeProps["complete"];
  labels: TraceTreeProps["labels"];
};

function SummaryCards({
  context,
  spans,
  startedAt,
  extent,
  rootSpan,
  labels,
}: Pane & {
  spans: readonly TraceSpan[];
  startedAt?: string | undefined;
  extent: number;
  rootSpan?: TraceSpan | undefined;
}) {
  const Card = context.component("ui.card");
  const start = precise(startedAt) ?? t("unavailable");
  const cards = [
    [labels.duration, ms(extent)],
    [t("spans"), String(spans.length)],
    [t("root-span"), rootSpan?.span ?? t("unavailable")],
    [t("start"), start],
  ] as const;
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="trace-summary">
      {cards.map(([label, value]) => (
        <Card key={label} variant="tile" title={label} description={value} />
      ))}
    </div>
  );
}

function parentsOf(byParent: ReadonlyMap<string | undefined, readonly TraceSpan[]>): string[] {
  return [...byParent.entries()].flatMap(([parent, children]) => (parent && children.length ? [parent] : []));
}
function isHidden(span: TraceSpan, byId: ReadonlyMap<string, TraceSpan>, collapsed: ReadonlySet<string>): boolean {
  const seen = new Set<string>();
  let parent = span.parentSpanId;
  while (parent && !seen.has(parent)) {
    if (collapsed.has(parent)) return true;
    seen.add(parent);
    parent = byId.get(parent)?.parentSpanId;
  }
  return false;
}
function WaterfallToolbar({
  context,
  complete,
  labels,
  extent,
  onCollapseAll,
}: Pane & { extent: number; onCollapseAll: () => void }) {
  const Alert = context.component<UiAlertProps>("ui.alert");
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      {!complete && <Alert>{labels.incomplete}</Alert>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button type="button" variant="outline" size="sm" onClick={onCollapseAll}>
          {t("collapse-all")}
        </Button>
      </div>
      <div className="flex min-w-0 items-end gap-2 text-meta text-muted">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex justify-between">
            <span>{ms(0)}</span>
            <span>{ms(extent)}</span>
          </div>
          <div aria-hidden="true" className="h-1 w-full rounded-[var(--radius-pill)] bg-[var(--surface-soft)]" />
        </div>
        <span className="w-20 shrink-0 text-right">{t("time")}</span>
      </div>
    </>
  );
}

function SpanToggle({
  context,
  collapsed,
  hasChildren,
  onToggle,
}: {
  context: UiReactComponentProps["context"];
  collapsed: boolean;
  hasChildren: boolean;
  onToggle: () => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  if (!hasChildren) return <span aria-hidden="true" className="inline-block w-6 shrink-0" />;
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={collapsed ? t("expand") : t("collapse")}
      onClick={onToggle}
    >
      {collapsed ? "▸" : "▾"}
    </Button>
  );
}

function SpanLabel({
  context,
  span,
  depth,
  active,
  collapsed,
  hasChildren,
  onToggle,
  onSelect,
}: {
  context: UiReactComponentProps["context"];
  span: TraceSpan;
  depth: number;
  active: boolean;
  collapsed: boolean;
  hasChildren: boolean;
  onToggle: () => void;
  onSelect: () => void;
}) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className={`flex min-w-0 grow basis-full items-center gap-1 lg:basis-0 ${padFor(depth)}`}>
      <SpanToggle context={context} collapsed={collapsed} hasChildren={hasChildren} onToggle={onToggle} />
      <Button
        type="button"
        variant={active ? "outline" : "ghost"}
        size="sm"
        className="min-w-0 flex-1 justify-start text-left"
        onClick={onSelect}
      >
        <span className="truncate font-mono">{span.span}</span>
      </Button>
    </div>
  );
}

type SpanRowProps = {
  context: UiReactComponentProps["context"];
  span: TraceSpan;
  depth: number;
  active: boolean;
  extent: number;
  collapsed: boolean;
  hasChildren: boolean;
  onToggle: () => void;
  onSelect: () => void;
};
function SpanRow(props: SpanRowProps) {
  const { context, span, depth, active, extent, collapsed, hasChildren, onToggle, onSelect } = props;
  const rowClass = `flex min-w-0 flex-wrap items-center gap-2 border-b border-line py-1 last:border-b-0 lg:flex-nowrap ${
    active ? "bg-[var(--surface-soft)]" : ""
  }`;
  return (
    <div data-testid="trace-row" className={rowClass}>
      <SpanLabel
        context={context}
        span={span}
        depth={depth}
        active={active}
        collapsed={collapsed}
        hasChildren={hasChildren}
        onToggle={onToggle}
        onSelect={onSelect}
      />
      <SpanBar span={span} depth={depth} extent={extent} />
      <span className="w-20 shrink-0 text-right font-mono text-meta tabular-nums">{ms(span.durationMs)}</span>
    </div>
  );
}

type WaterfallRowsProps = {
  context: UiReactComponentProps["context"];
  selected: TraceSpan;
  extent: number;
  visible: readonly Ordered[];
  byParent: ReadonlyMap<string | undefined, readonly TraceSpan[]>;
  collapsed: ReadonlySet<string>;
  onToggle: (spanId: string) => void;
  onSelect: (spanId: string) => void;
};
function WaterfallRows(props: WaterfallRowsProps) {
  const { context, selected, extent, visible, byParent, collapsed, onToggle, onSelect } = props;
  return (
    <div className="flex min-w-0 flex-col">
      {visible.map(({ span, depth }) => (
        <SpanRow
          key={span.spanId}
          context={context}
          span={span}
          depth={depth}
          active={span.spanId === selected.spanId}
          extent={extent}
          collapsed={collapsed.has(span.spanId)}
          hasChildren={(byParent.get(span.spanId)?.length ?? 0) > 0}
          onToggle={() => {
            onToggle(span.spanId);
          }}
          onSelect={() => {
            onSelect(span.spanId);
          }}
        />
      ))}
    </div>
  );
}

type WaterfallContentProps = Pane & {
  selected: TraceSpan;
  extent: number;
  visible: readonly Ordered[];
  byParent: ReadonlyMap<string | undefined, readonly TraceSpan[]>;
  collapsed: ReadonlySet<string>;
  onCollapseAll: () => void;
  onToggle: (spanId: string) => void;
  onSelect: (spanId: string) => void;
};
function WaterfallContent(props: WaterfallContentProps) {
  const { context, selected, extent, complete, labels, visible, byParent, collapsed, onCollapseAll } = props;
  const { onToggle, onSelect } = props;
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <WaterfallToolbar
        context={context}
        complete={complete}
        labels={labels}
        extent={extent}
        onCollapseAll={onCollapseAll}
      />
      <WaterfallRows
        context={context}
        selected={selected}
        extent={extent}
        visible={visible}
        byParent={byParent}
        collapsed={collapsed}
        onToggle={onToggle}
        onSelect={onSelect}
      />
      <div className="border-t border-line pt-2">
        <TraceLegend labels={labels} />
      </div>
    </div>
  );
}

type WaterfallProps = Pane & {
  selected: TraceSpan;
  extent: number;
  ordered: readonly Ordered[];
  byParent: ReadonlyMap<string | undefined, TraceSpan[]>;
  byId: ReadonlyMap<string, TraceSpan>;
  select: (id: string) => void;
};
function Waterfall(props: WaterfallProps) {
  const { context, selected, extent, complete, labels, ordered, byParent, byId, select } = props;
  const Card = context.component("ui.card");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const parents = parentsOf(byParent);
  const visible = ordered.filter(({ span }) => !isHidden(span, byId, collapsed));
  const toggle = (spanId: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(spanId)) next.delete(spanId);
      else next.add(spanId);
      return next;
    });
  };
  const collapseAll = () => {
    setCollapsed(new Set(parents));
  };
  const content = (
    <WaterfallContent
      context={context}
      selected={selected}
      extent={extent}
      complete={complete}
      labels={labels}
      visible={visible}
      byParent={byParent}
      collapsed={collapsed}
      onCollapseAll={collapseAll}
      onToggle={toggle}
      onSelect={select}
    />
  );
  return <Card title={t("tree")} className="min-w-0" content={content} />;
}

type Field = { id: string; label: string; value: string; copy?: string };
function fieldError(selected: TraceSpan, labels: TraceTreeProps["labels"]): string {
  const error = [selected.errorType, selected.errorCode].filter((value): value is string => Boolean(value)).join(" · ");
  return error || (selected.status === "error" ? labels.error : "—");
}
function selfLabel(selected: TraceSpan, children: readonly TraceSpan[], complete: boolean): string {
  return complete ? ms(selfTime(selected, children)) : "—";
}
function shareLabel(selected: TraceSpan, extent: number, complete: boolean): string {
  return complete && extent > 0 ? `${String(Math.round((selected.durationMs / extent) * 100))}%` : "—";
}
function parentField(selected: TraceSpan): Field {
  const parent = selected.parentSpanId;
  return {
    id: "parent-span-id",
    label: t("parent-span-id"),
    value: parent ?? "—",
    ...(parent ? { copy: parent } : {}),
  };
}
function inspectorFields(
  selected: TraceSpan,
  extent: number,
  complete: boolean,
  labels: TraceTreeProps["labels"],
  children: readonly TraceSpan[],
): Field[] {
  return [
    { id: "span-id", label: t("span-id"), value: selected.spanId, copy: selected.spanId },
    parentField(selected),
    { id: "plugin", label: t("plugin"), value: selected.plugin ?? "—" },
    { id: "service-method", label: t("service-method"), value: selected.span },
    { id: "offset", label: t("offset"), value: ms(selected.startOffsetMs) },
    { id: "duration", label: labels.duration, value: ms(selected.durationMs) },
    { id: "self", label: labels.self, value: selfLabel(selected, children, complete) },
    { id: "share", label: labels.share, value: shareLabel(selected, extent, complete) },
    { id: "error", label: labels.error, value: fieldError(selected, labels) },
  ];
}
function fieldItems(fields: readonly Field[], CopyKey: UiComponentType<UiCopyKeyProps>): UiDefinitionListItem[] {
  return fields.map((field) => ({
    id: field.id,
    label: field.label,
    value: field.copy ? <CopyKey value={field.copy} label={field.label} /> : field.value,
  }));
}
type UiDefinitionListItem = { id: string; label: string; value: ReactNode };
function InspectorContent({
  context,
  selected,
  fields,
  raw,
  display,
  eventHref,
}: {
  context: UiReactComponentProps["context"];
  selected: TraceSpan;
  fields: readonly Field[];
  raw: string;
  display: string;
  eventHref?: string | undefined;
}) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  const List = context.component<UiDefinitionListProps>("ui.definition-list");
  const Code = context.component<UiCodeFrameProps>("ui.code-frame");
  const CopyKey = context.component<UiCopyKeyProps>("ui.copy-key");
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Badge variant={selected.status === "error" ? "attention" : "code"}>{selected.status}</Badge>
        {eventHref ? (
          <Button variant="outline" size="sm" href={eventHref}>
            {t("receipt")}
          </Button>
        ) : null}
      </div>
      <List variant="rows" items={fieldItems(fields.slice(0, 4), CopyKey)} />
      <List items={fieldItems(fields.slice(4), CopyKey)} />
      <Code title={t("span-json")} language="json" code={display} copy={raw} />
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
  eventHref,
}: Pane & {
  selected: TraceSpan;
  extent: number;
  children: readonly TraceSpan[];
  eventHref?: string | undefined;
}) {
  const Card = context.component("ui.card");
  const fields = inspectorFields(selected, extent, complete, labels, children);
  const raw = JSON.stringify(selected, null, 2);
  const display = JSON.stringify(
    { ...selected, durationMs: roundMs(selected.durationMs), startOffsetMs: roundMs(selected.startOffsetMs) },
    null,
    2,
  );
  return (
    <Card
      title={selected.span}
      className="min-w-0 self-start lg:sticky lg:top-4"
      content={
        <InspectorContent
          context={context}
          selected={selected}
          fields={fields}
          raw={raw}
          display={display}
          eventHref={eventHref}
        />
      }
    />
  );
}

function chooseSpan(
  spans: readonly TraceSpan[],
  ordered: readonly Ordered[],
  selectedId?: string,
): TraceSpan | undefined {
  return spans.find(({ spanId }) => spanId === selectedId) ?? ordered[0]?.span ?? spans[0];
}
function rootSpanOf(ordered: readonly Ordered[]): TraceSpan | undefined {
  return ordered.find(({ depth }) => depth === 0)?.span;
}
function spanExtent(spans: readonly TraceSpan[]): number {
  return Math.max(0, ...spans.map((span) => span.startOffsetMs + span.durationMs));
}
function traceProps(
  props: TraceTreeProps | undefined,
  contextProps: UiReactComponentProps["context"]["props"],
): TraceTreeProps | undefined {
  return props ?? (contextProps as TraceTreeProps | undefined);
}
export default function TraceTree({ context, props }: UiReactComponentProps<TraceTreeProps>) {
  const [selectedId, select] = useState<string>();
  const Alert = context.component<UiAlertProps>("ui.alert");
  const raw = traceProps(props, context.props);
  const empty = raw?.labels.empty ?? "";
  if (!raw || raw.spans.length === 0) return <Alert>{empty}</Alert>;
  const { spans, complete, labels } = raw;
  const { ordered, byParent, byId } = hierarchy(spans);
  const selected = chooseSpan(spans, ordered, selectedId);
  if (!selected) return <Alert>{labels.empty}</Alert>;
  const extent = spanExtent(spans);
  const rootSpan = rootSpanOf(ordered);
  const pane = { context, selected, extent, complete, labels };
  return (
    <section className="flex min-w-0 flex-col gap-4">
      <SummaryCards
        context={context}
        spans={spans}
        startedAt={raw.startedAt}
        extent={extent}
        rootSpan={rootSpan}
        complete={complete}
        labels={labels}
      />
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(300px,1fr)]">
        <Waterfall {...pane} ordered={ordered} byParent={byParent} byId={byId} select={select} />
        <Inspector {...pane} children={byParent.get(selected.spanId) ?? []} eventHref={raw.eventHref} />
      </div>
    </section>
  );
}
