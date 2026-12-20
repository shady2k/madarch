import { enumLabel, translateDefault } from "@madarch/contract-i18n";
import { t } from "./messages.ts";
import { useEffect, useState, type ReactElement } from "react";
import {
  hashHref,
  record,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";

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
  return Array.isArray(items) ? items.map(record).filter((item) => item !== undefined) : [];
};
function metaField(raw: Record<string, unknown> | undefined, key: string, fallback: string): string {
  const preset = record(raw?.preset);
  return translateDefault(preset?.presentation, key, str(record(raw?.state)?.[key]) ?? str(preset?.[key]) ?? fallback);
}
function displayValue(context: UiComponentContext, operation: string, value: string): string {
  const descriptor = context.operations.find(({ name }) => name === operation);
  return descriptor ? enumLabel(descriptor.owner, descriptor.collection?.locales, value) : value;
}
const toItems = (context: UiComponentContext, raw: unknown, op: string): readonly RowItem[] =>
  listOf(raw).flatMap((r) => {
    const [id, label] = [str(r.id), str(r.title) ?? str(r.name) ?? str(r.question)];
    if (!id || !label) return [];
    const badge = str(r.status) ?? str(r.priority);
    return [
      { label, href: hashHref("collection", op, id), ...(badge ? { badge: displayValue(context, op, badge) } : {}) },
    ];
  });
function pickMilestone(raw: unknown): Milestone | undefined {
  const first = listOf(raw)[0];
  if (!first) return undefined;
  const [id, name] = [str(first.id), str(first.name) ?? str(first.title)];
  if (!id || !name) return undefined;
  const [status, criterion] = [str(first.status), str(first.criterion)];
  return { id, name, ...(status ? { status } : {}), ...(criterion ? { criterion } : {}) };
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
    title: metaField(raw, "title", t("workspace")),
    description: metaField(raw, "description", ""),
    ...(milestone ? { milestone } : {}),
    questions: toItems(ctx, qRaw, "open-question.list"),
    tasks: toItems(ctx, tRaw, "task.list"),
  };
}
function HomeCards({ context, state }: { context: UiComponentContext; state: HomeState }): ReactElement {
  const Card = context.component("ui.card");
  const { milestone, questions, tasks } = state;
  return (
    <div className="flex flex-col gap-3">
      {milestone ? (
        <Card
          title={t("milestone-name", { name: milestone.name })}
          path={["collection", "milestone.list", milestone.id]}
          badge={milestone.status ? displayValue(context, "milestone.list", milestone.status) : undefined}
          description={milestone.criterion}
        />
      ) : null}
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
    </div>
  );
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
  if (!state) return <p className="m-0 text-small text-muted">{t("loading")}</p>;
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <div className="ui-home-view flex flex-col gap-4">
      <PageHeader title={state.title} {...(state.description ? { description: state.description } : {})} />
      <HomeCards context={context} state={state} />
    </div>
  );
}
