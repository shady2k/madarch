import { translateDefault } from "@madarch/contract-i18n";
import { useEffect, useState } from "react";
import { hashHref, record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
const has = (context: UiComponentContext, name: string) => context.operations.some((op) => op.name === name);
async function read(context: UiComponentContext, name: string, input: object) {
  return has(context, name) ? record(await context.invoke(name, input, context.signal).catch(() => null)) : undefined;
}
async function entries(context: UiComponentContext, name: string, input: object = {}) {
  const rows = (await read(context, name, { limit: 10, ...input }))?.items;
  if (!Array.isArray(rows)) return [];
  return (rows as unknown[]).map(record).flatMap((row) => {
    if (typeof row?.id !== "string") return [];
    const nameValue = row.title ?? row.name;
    const label = typeof nameValue === "string" ? nameValue : row.id;
    const date = typeof row.updatedAt === "string" ? row.updatedAt : "";
    const meta = name === "open-question.list" && !row.evidence ? t("question-evidence") : undefined;
    return [{ label, date, meta, href: hashHref("collection", name, row.id) }];
  });
}
const titleOf = (raw: Readonly<Record<string, unknown>> | undefined) => {
  const preset = record(raw?.preset);
  const title = record(raw?.state)?.title ?? preset?.title;
  return translateDefault(preset?.presentation, "title", typeof title === "string" ? title : t("project-map"));
};
async function load(context: UiComponentContext) {
  const [raw, milestones, decisions, questions, scenarios, ev] = await Promise.all([
    read(context, "template.state", {}),
    entries(context, "milestone.list", { where: { status: "active" }, limit: 1 }),
    entries(context, "adr.list"),
    entries(context, "open-question.list", { where: { status: "open" } }),
    entries(context, "use-case.list"),
    read(context, "events.list", { limit: 1 }),
  ]);
  if (!milestones.length) milestones.push(...(await entries(context, "milestone.list", { limit: 1 })));
  const hasEvents = Array.isArray(ev?.items) && ev.items.length > 0;
  return { title: titleOf(raw), milestones, decisions, questions, scenarios, hasEvents };
}
type Props = { context: UiComponentContext; data: Awaited<ReturnType<typeof load>> };
function ProjectMap({ context, data, hidden }: Props & { hidden: boolean }) {
  const Evidence = context.component("ui.evidence-panel");
  const Card = context.component("ui.card");
  const [a, d, q, w] = [t("architecture"), t("decisions"), t("questions"), t("work")];
  const s1 = { overview: t("overview"), storage: t("storage"), architecture: a, kernel: a };
  const sections = { ...s1, domains: t("domains"), decisions: d, questions: q, work: w };
  return (
    <div hidden={hidden}>
      <Evidence
        page="home"
        Link={context.component("ui.statement-link")}
        sections={sections}
        topic={{ name: "kernel-cordis-registration", label: t("plugin-connection") }}
      />
      <div className="home-project-cards">
        <Card title={t("domains")} path={["collection", "use-case.list"]} items={data.scenarios} />
        <Card title={t("decisions")} path={["collection", "adr.list"]} items={data.decisions} />
        <Card title={t("questions")} path={["collection", "open-question.list"]} items={data.questions} />
      </div>
      {has(context, "file.list") && <a href={hashHref("collection", "file.list")}>{t("files")}</a>}
    </div>
  );
}
function HomePage({ context, data }: Props) {
  const Header = context.component("ui.page-header");
  const Tabs = context.component("ui.tabs");
  const [path = "#", query] = (location.hash || "#").split("?");
  const [tab, select] = useState(() => new URLSearchParams(query).get("tab") ?? "map");
  const items = Object.entries({ map: t("project-map"), changes: t("changes"), work: t("work") }).map(
    ([id, label]) => ({ id, label }),
  );
  const onSelect = (id: string) => {
    history.replaceState(history.state, "", `${path}?tab=${id}`);
    select(id);
  };
  return (
    <div className="ui-home-view home-project-map">
      <Header title={data.title} titleScale="project">
        <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      </Header>
      <ProjectMap context={context} data={data} hidden={tab !== "map"} />
      <Activity context={context} data={data} changes={tab === "changes"} />
    </div>
  );
}
function Activity({ context, data, changes }: Props & { changes: boolean }) {
  const Card = context.component("ui.card");
  if (changes) {
    const items = [...data.decisions, ...data.questions, ...data.milestones]
      .filter(({ date }) => date)
      .sort((a, b) => b.date.localeCompare(a.date));
    if (has(context, "events.list") && (data.hasEvents || !items.length)) {
      const Events = context.component<{ readonly embedded?: boolean; readonly limit?: number }>("view.events");
      return <Events embedded limit={20} />;
    }
    return <Card title={t("changes")} items={items} />;
  }
  const list = hashHref("collection", "task.list");
  const items = [
    { label: t("tasks"), href: list },
    { label: t("board"), href: list + "?view=board" },
  ];
  return <Card title={t("work")} items={(has(context, "task.list") ? items : []).concat(data.milestones)} />;
}
export default function HomeView({ context }: UiReactComponentProps) {
  const [data, setData] = useState<Props["data"]>();
  useEffect(() => {
    void load(context).then((next) => {
      if (!context.signal.aborted) setData(next);
    });
  }, [context]);
  return data ? <HomePage context={context} data={data} /> : <p role="status">{t("loading")}</p>;
}
