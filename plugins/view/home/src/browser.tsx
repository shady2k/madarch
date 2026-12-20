import { enumLabel, translateDefault } from "@madarch/contract-i18n";
import { useEffect, useState, type ReactElement } from "react";
import { hashHref, record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
type Data = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
function rows(value: unknown): Data[] {
  const items: unknown = record(value)?.items ?? value;
  return Array.isArray(items) ? items.map(record).filter((item) => item !== undefined) : [];
}
function opts(ctx: UiComponentContext, name: string, input: Data) {
  return ctx.operations.some((op) => op.name === name) ? ctx.invoke(name, input, ctx.signal).catch(() => null) : null;
}
function entry(ctx: UiComponentContext, name: string, row: Data) {
  const id = str(row.id);
  if (!id) return [];
  const op = ctx.operations.find((candidate) => candidate.name === name);
  const badge = str(row.status ?? row.priority);
  return [
    {
      label: str(row.title ?? row.name) ?? id,
      href: hashHref("collection", name, id),
      ...(op && badge ? { badge: enumLabel(op.owner, op.collection?.locales, badge) } : {}),
    },
  ];
}
const metadata = (raw: unknown) => ({ preset: record(record(raw)?.preset), state: record(record(raw)?.state) });
async function load(context: UiComponentContext) {
  const [raw, active, all, questions, tasks, decisions] = await Promise.all([
    opts(context, "template.state", {}),
    opts(context, "milestone.list", { where: { status: "active" }, limit: 1 }),
    opts(context, "milestone.list", { limit: 1 }),
    opts(context, "open-question.list", { where: { status: "open" }, limit: 10 }),
    opts(context, "task.list", { limit: 10 }),
    opts(context, "adr.list", { identifier: "ADR-0003", limit: 1 }),
  ]);
  const { preset, state } = metadata(raw);
  return {
    title: translateDefault(preset?.presentation, "title", str(state?.title ?? preset?.title) ?? t("workspace")),
    revision: state?.version,
    milestone: [...rows(active), ...rows(all)].flatMap((row) => entry(context, "milestone.list", row))[0],
    questions: rows(questions).flatMap((row) => entry(context, "open-question.list", row)),
    tasks: rows(tasks).flatMap((row) => entry(context, "task.list", row)),
    decisions: rows(decisions).flatMap((row) => entry(context, "adr.list", row)),
  };
}
function ProjectStatements({ context }: { context: UiComponentContext }): ReactElement {
  const Evidence = context.component("ui.evidence-panel");
  const Link = context.component("ui.statement-link");
  const sections = {
    kernel: t("architecture"),
    architecture: t("architecture"),
    domains: t("domains"),
    decisions: t("decisions"),
    questions: t("open-questions"),
    work: t("work"),
  };
  return <Evidence page="home" Link={Link} fallback={t("no-statements")} sections={sections} />;
}
function Cards({ context, data }: { context: UiComponentContext; data: Awaited<ReturnType<typeof load>> }) {
  const Card = context.component("ui.card");
  const { milestone, questions, tasks, decisions } = data;
  const files = context.operations.some((op) => op.name === "file.list");
  return (
    <>
      <div className="flex flex-wrap gap-3">
        {decisions.map(({ label, href }) => (
          <a key={href} href={href}>
            {label}
          </a>
        ))}
        {files ? <a href={hashHref("collection", "file.list")}>{t("files")}</a> : null}
      </div>
      <div className="home-project-cards">
        {milestone ? <Card {...milestone} title={t("milestone-name", { name: milestone.label })} /> : null}
        <Card
          title={t("open-questions")}
          path={["collection", "open-question.list"]}
          items={questions}
          emptyMessage={t("no-open-questions")}
        />
        <Card title={t("tasks")} path={["collection", "task.list"]} items={tasks} emptyMessage={t("no-tasks-yet")} />
      </div>
    </>
  );
}
export default function HomeView({ context }: UiReactComponentProps): ReactElement {
  const [data, setData] = useState<Awaited<ReturnType<typeof load>>>();
  useEffect(() => {
    let active = true;
    void load(context).then((next) => {
      if (active) setData(next);
    });
    return () => void (active = false);
  }, [context]);
  if (!data) return <p className="text-small text-muted">{t("loading")}</p>;
  const Header = context.component("ui.page-header");
  const Badge = context.component("ui.badge");
  return (
    <div className="ui-home-view home-project-map">
      <Header title={data.title} />
      {typeof data.revision === "number" ? (
        <Badge variant="outline">{t("revision", { revision: data.revision })}</Badge>
      ) : null}
      <ProjectStatements context={context} />
      <Cards context={context} data={data} />
    </div>
  );
}
