import type { ReactElement } from "react";
import {
  type UiBadgeProps,
  type UiDependencyNode,
  type UiDependencyViewProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

const STATUS_LABELS: Record<UiDependencyNode["status"], () => string> = {
  pending: () => t("status-pending"),
  waiting: () => t("status-waiting"),
  running: () => t("status-running"),
  done: () => t("status-done"),
  skipped: () => t("status-skipped"),
  failed: () => t("status-failed"),
};

const REASON_LABELS: Record<UiDependencyNode["reason"], () => string> = {
  selected: () => t("reason-selected"),
  dependency: () => t("reason-dependency"),
  gap: () => t("reason-gap"),
  split: () => t("reason-split"),
};

const STATUS_VARIANT = {
  pending: "outline",
  waiting: "outline",
  running: "proc",
  done: "key",
  skipped: "neutral",
  failed: "attention",
} as const;

function NodeBadge({
  context,
  node,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly node: UiDependencyNode;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return <Badge variant={STATUS_VARIANT[node.status]}>{STATUS_LABELS[node.status]()}</Badge>;
}

function NodeSummary({
  context,
  node,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly node: UiDependencyNode;
}): ReactElement {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className="min-w-0 text-body font-medium text-ink [overflow-wrap:anywhere]">{node.title}</span>
      <NodeBadge context={context} node={node} />
      <Badge variant="outline">{REASON_LABELS[node.reason]()}</Badge>
    </div>
  );
}

const opaqueValue = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/i;
const isOpaque = (value: string) => value.includes("/") || value.includes(":") || opaqueValue.test(value);
function NodeDetails({
  node,
  titleById,
}: {
  readonly node: UiDependencyNode;
  readonly titleById: ReadonlyMap<string, string>;
}): ReactElement | null {
  const rawDetails = [node.summary, node.error, node.skipReason];
  const details = [...new Set(rawDetails.filter((value): value is string => Boolean(value) && value !== node.title))];
  const deps = node.dependsOn
    .map((id) => titleById.get(id) ?? (isOpaque(id) ? undefined : id))
    .filter((value): value is string => Boolean(value));
  if (!details.length && !deps.length) return null;
  return (
    <div className="flex min-w-0 flex-col gap-0.5 text-small text-secondary">
      {details.length > 0 ? <span className="[overflow-wrap:anywhere]">{details.join(" · ")}</span> : null}
      {deps.length > 0 ? (
        <span className="[overflow-wrap:anywhere]">{t("depends-on", { ids: deps.join(", ") })}</span>
      ) : null}
    </div>
  );
}

function ListRow({
  context,
  node,
  titleById,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly node: UiDependencyNode;
  readonly titleById: ReadonlyMap<string, string>;
}): ReactElement {
  return (
    <li
      className="flex min-w-0 flex-col gap-1 border-b border-line py-2 last:border-b-0"
      data-node-id={node.id}
      data-node-status={node.status}
    >
      <NodeSummary context={context} node={node} />
      <NodeDetails node={node} titleById={titleById} />
    </li>
  );
}

function ListView({
  context,
  nodes,
  titleById,
}: {
  readonly context: UiReactComponentProps["context"];
  readonly nodes: readonly UiDependencyNode[];
  readonly titleById: ReadonlyMap<string, string>;
}): ReactElement {
  return (
    <ul className="m-0 min-w-0 list-none p-0" data-testid="dependency-list">
      {nodes.map((node) => (
        <ListRow key={node.id} context={context} node={node} titleById={titleById} />
      ))}
    </ul>
  );
}

export default function DependencyView({ context, props }: UiReactComponentProps<UiDependencyViewProps>): ReactElement {
  const raw = (props ?? context.props) as Partial<UiDependencyViewProps> | undefined;
  const nodes = raw?.nodes ?? [];
  const titleById = new Map(nodes.map((node) => [node.id, node.title]));
  return (
    <section className="flex min-w-0 flex-col gap-2" data-testid="dependency-view" data-view="list">
      {nodes.length === 0 ? (
        <p className="m-0 text-small text-muted">{t("empty")}</p>
      ) : (
        <ListView context={context} nodes={nodes} titleById={titleById} />
      )}
    </section>
  );
}
