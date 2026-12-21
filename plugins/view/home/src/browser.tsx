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
async function load(context: UiComponentContext) {
  const [raw, milestones, decisions, questions, scenarios] = await Promise.all([
    read(context, "template.state", {}),
    entries(context, "milestone.list", { where: { status: "active" }, limit: 1 }),
    entries(context, "adr.list"),
    entries(context, "open-question.list", { where: { status: "open" } }),
    entries(context, "use-case.list"),
  ]);
  const preset = record(raw?.preset);
  const title = record(raw?.state)?.title ?? preset?.title;
  const heading = translateDefault(preset?.presentation, "title", typeof title === "string" ? title : t("project-map"));
  return { title: heading, milestones, decisions, questions, scenarios };
}
type Data = Awaited<ReturnType<typeof load>>;
type Props = { context: UiComponentContext; data: Data };
function ProjectMap({ context, data }: Props) {
  const Evidence = context.component("ui.evidence-panel");
  const Card = context.component("ui.card");
  const sections = {
    overview: t("overview"),
    storage: t("storage"),
    architecture: t("architecture"),
    kernel: t("architecture"),
    domains: t("domains"),
    decisions: t("decisions"),
    questions: t("questions"),
    work: t("work"),
  };
  return (
    <>
      <Evidence
        page="home"
        Link={context.component("ui.statement-link")}
        sections={sections}
        labelStatement={(text: string, section: string) =>
          section !== "overview" && /\bcordis\b/i.test(text) && /register|compos|подключ|регистр/i.test(text)
            ? t("plugin-connection")
            : undefined
        }
      />
      <div className="home-project-cards">
        <Card title={t("domains")} items={data.scenarios} />
        <Card title={t("decisions")} items={data.decisions} />
        <Card title={t("questions")} items={data.questions} />
      </div>
      {has(context, "file.list") && <a href={hashHref("collection", "file.list")}>{t("files")}</a>}
    </>
  );
}
function HomePage({ context, data }: Props) {
  const Header = context.component("ui.page-header");
  const Tabs = context.component("ui.tabs");
  const [path = "#", query] = location.hash.split("?");
  const tab = new URLSearchParams(query).get("tab") ?? "map";
  const labels = { map: t("project-map"), changes: t("changes"), work: t("work") };
  const items = Object.entries(labels).map(([id, label]) => ({ id, label, href: `${path || "#"}?tab=${id}` }));
  return (
    <div className="ui-home-view home-project-map [&_[data-section=overview]_.statement-link]:text-lg lg:[&_[data-section=overview]_.statement-link]:text-xl">
      <Header title={data.title} data-title-scale="project">
        <Tabs activeId={tab} label={t("project-map")} items={items} />
      </Header>
      {tab === "map" && <ProjectMap context={context} data={data} />}
      <Activity context={context} data={data} changes={tab === "changes"} />
    </div>
  );
}
function Activity({ context, data, changes }: Props & { changes: boolean }) {
  const Card = context.component("ui.card");
  if (changes) {
    const items = [...data.decisions, ...data.questions, ...data.milestones]
      .sort((a, b) => b.date.localeCompare(a.date))
      .filter(({ date }) => date);
    return <Card title={t("changes")} items={items} emptyMessage={t("no-changes")} />;
  }
  const list = hashHref("collection", "task.list");
  const items = [
    { label: t("tasks"), href: list },
    { label: t("board"), href: list + "?view=board" },
  ];
  return <Card title={t("work")} items={(has(context, "task.list") ? items : []).concat(data.milestones)} />;
}
export default function HomeView({ context }: UiReactComponentProps) {
  const [data, setData] = useState<Data>();
  useEffect(() => {
    void load(context).then((next) => {
      if (!context.signal.aborted) setData(next);
    });
  }, [context]);
  return data ? <HomePage context={context} data={data} /> : <p role="status">{t("loading")}</p>;
}
