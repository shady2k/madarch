import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  type UiComponentContext,
  type UiComponentNode,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { PageHeader, PageTitle, Paragraph, Stack } from "@madarch/ui-primitives";

type RowItem = { readonly label: string; readonly href: string; readonly badge?: string };
type Milestone = { readonly id: string; readonly name: string; readonly status?: string; readonly criterion?: string };
type HomeState = {
  readonly title: string;
  readonly description: string;
  readonly milestone?: Milestone;
  readonly questions: readonly RowItem[];
  readonly tasks: readonly RowItem[];
};
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const listOf = (raw: unknown): readonly Record<string, unknown>[] => {
  const items: unknown = record(raw)?.items ?? raw;
  if (!Array.isArray(items)) return [];
  return items.flatMap((x) => {
    const r = record(x);
    return r ? [r] : [];
  });
};
const metaField = (raw: Record<string, unknown> | undefined, key: string, fb: string) =>
  str(record(raw?.state)?.[key]) ?? str(record(raw?.preset)?.[key]) ?? fb;
const toItems = (raw: unknown, op: string): readonly RowItem[] =>
  listOf(raw).flatMap((r) => {
    const [id, label] = [str(r.id), str(r.title) ?? str(r.name) ?? str(r.question)];
    if (!id || !label) return [];
    const badge = str(r.status) ?? str(r.priority);
    return [{ label, href: hashHref("collection", op, id), ...(badge ? { badge } : {}) }];
  });
function pickMilestone(raw: unknown): Milestone | undefined {
  const first = listOf(raw)[0];
  if (!first) return undefined;
  const [id, name] = [str(first.id), str(first.name) ?? str(first.title)];
  if (!id || !name) return undefined;
  const ms: { id: string; name: string; status?: string; criterion?: string } = { id, name };
  const [status, criterion] = [str(first.status), str(first.criterion)];
  if (status) ms.status = status;
  if (criterion) ms.criterion = criterion;
  return ms;
}
async function invokeOpt(ctx: UiComponentContext, op: string, input: Record<string, unknown>) {
  return ctx.operations.some((o) => o.name === op)
    ? ctx.invoke(op, input, ctx.signal).catch(() => undefined)
    : undefined;
}
async function loadHome(ctx: UiComponentContext): Promise<HomeState> {
  const [rawState, activeMs, anyMs, qRaw, tRaw] = await Promise.all([
    invokeOpt(ctx, "template.state", {}),
    invokeOpt(ctx, "milestone.list", { where: { status: "active" }, limit: 1 }),
    invokeOpt(ctx, "milestone.list", { limit: 1 }),
    invokeOpt(ctx, "open-question.list", { limit: 10 }),
    invokeOpt(ctx, "task.list", { limit: 10 }),
  ]);
  const raw = record(rawState);
  const milestone = pickMilestone(activeMs) ?? pickMilestone(anyMs);
  return {
    title: metaField(raw, "title", "Рабочее пространство"),
    description: metaField(raw, "description", ""),
    ...(milestone ? { milestone } : {}),
    questions: toItems(qRaw, "open-question.list"),
    tasks: toItems(tRaw, "task.list"),
  };
}
function CardSlot({
  context,
  node,
}: {
  readonly context: UiComponentContext;
  readonly node: UiComponentNode;
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let active = true;
    void context.renderComponent(node, context.signal).then((el) => {
      if (active && ref.current) ref.current.replaceChildren(el);
    });
    return () => {
      active = false;
    };
  }, [context, node]);
  return <div ref={ref} />;
}
function listCard(id: string, title: string, op: string, items: readonly RowItem[], empty: string): UiComponentNode {
  return {
    componentId: "ui.card",
    instanceId: id,
    props: { title, path: ["collection", op], badge: String(items.length), items, emptyMessage: empty },
  };
}
function buildHomeNodes(state: HomeState): readonly UiComponentNode[] {
  const m = state.milestone;
  const msCard: UiComponentNode[] = m
    ? [
        {
          componentId: "ui.card",
          instanceId: "home-milestone",
          props: {
            title: `Веха: ${m.name}`,
            path: ["collection", "milestone.list", m.id],
            ...(m.status ? { badge: m.status } : {}),
            ...(m.criterion ? { description: m.criterion } : {}),
          },
        },
      ]
    : [];
  return [
    ...msCard,
    listCard("home-questions", "Открытые вопросы", "open-question.list", state.questions, "Нет открытых вопросов."),
    listCard("home-tasks", "Задачи", "task.list", state.tasks, "Задач пока нет."),
  ];
}
export default function HomeView({ context }: UiReactComponentProps): ReactElement {
  const [state, setState] = useState<HomeState | null>(null);
  useEffect(() => {
    let active = true;
    void loadHome(context).then((next) => {
      if (active) setState(next);
    });
    return () => {
      active = false;
    };
  }, [context]);
  const nodes = useMemo(() => (state ? buildHomeNodes(state) : []), [state]);
  if (!state) return <Paragraph className="text-small text-muted">Загрузка…</Paragraph>;
  return (
    <Stack gap={4} className="ui-home-view">
      <PageHeader>
        <PageTitle>{state.title}</PageTitle>
        {state.description ? <Paragraph className="text-small text-secondary">{state.description}</Paragraph> : null}
      </PageHeader>
      <Stack gap={3}>
        {nodes.map((node) => (
          <CardSlot key={node.instanceId} context={context} node={node} />
        ))}
      </Stack>
    </Stack>
  );
}
