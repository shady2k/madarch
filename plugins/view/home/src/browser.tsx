import { enumLabel, translateDefault } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useEffect, useState, type ReactElement } from "react";
import { hashHref, record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { PageHeader, PageTitle, Paragraph, Stack } from "@madarch/ui-primitives";

type RowItem = { readonly label: string; readonly href: string; readonly badge?: string };
type Milestone = {
  readonly id: string;
  readonly name: string;
  readonly status: string | undefined;
  readonly criterion: string | undefined;
};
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
  return Array.isArray(items) ? items.map(record).filter((item) => item !== undefined) : [];
};
function metaField(raw: Record<string, unknown> | undefined, key: string, fb: string): string {
  const preset = record(raw?.preset);
  return translateDefault(preset?.presentation, key, str(record(raw?.state)?.[key]) ?? str(preset?.[key]) ?? fb);
}
const toItems = (ctx: UiComponentContext, raw: unknown, op: string): readonly RowItem[] =>
  listOf(raw).flatMap((r) => {
    const [id, label] = [str(r.id), str(r.title) ?? str(r.name) ?? str(r.question)];
    if (!id || !label) return [];
    const badge = str(r.status) ?? str(r.priority);
    return [{ label, href: hashHref("collection", op, id), ...(badge ? { badge: displayValue(ctx, op, badge) } : {}) }];
  });
function displayValue(ctx: UiComponentContext, operation: string, value: string): string {
  const op = ctx.operations.find(({ name }) => name === operation);
  return op ? enumLabel(op.owner, op.collection?.locales, value) : value;
}
function pickMilestone(ctx: UiComponentContext, raw: unknown): Milestone | undefined {
  const first = listOf(raw)[0];
  if (!first) return undefined;
  const [id, name] = [str(first.id), str(first.name) ?? str(first.title)];
  if (!id || !name) return undefined;
  const status = str(first.status);
  return { id, name, status: status && displayValue(ctx, "milestone.list", status), criterion: str(first.criterion) };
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
  const milestone = pickMilestone(ctx, activeMs) ?? pickMilestone(ctx, anyMs);
  return {
    title: metaField(record(rawState), "title", t("workspace")),
    description: metaField(record(rawState), "description", ""),
    ...(milestone ? { milestone } : {}),
    questions: toItems(ctx, qRaw, "open-question.list"),
    tasks: toItems(ctx, tRaw, "task.list"),
  };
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
  if (!state) return <Paragraph className="text-small text-muted">{t("loading")}</Paragraph>;
  return (
    <Stack gap={4} className="ui-home-view">
      <PageHeader>
        <PageTitle>{state.title}</PageTitle>
        {state.description ? <Paragraph className="text-small text-secondary">{state.description}</Paragraph> : null}
      </PageHeader>
      <HomeCards context={context} state={state} />
    </Stack>
  );
}

function HomeCards({ context, state }: { context: UiComponentContext; state: HomeState }): ReactElement {
  const Card = context.component("ui.card");
  const { milestone, questions, tasks } = state;
  return (
    <Stack gap={3}>
      {milestone && (
        <Card
          title={t("milestone-name", { name: milestone.name })}
          path={["collection", "milestone.list", milestone.id]}
          badge={milestone.status}
          description={milestone.criterion}
        />
      )}
      <Card
        title={t("open-questions")}
        path={["collection", "open-question.list"]}
        badge={String(questions.length)}
        items={questions}
        emptyMessage={t("no-open-questions")}
      />
      <Card
        title={t("tasks")}
        path={["collection", "task.list"]}
        badge={String(tasks.length)}
        items={tasks}
        emptyMessage={t("no-tasks-yet")}
      />
    </Stack>
  );
}
