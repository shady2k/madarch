import { translateDefault } from "@madarch/contract-i18n";
import { useEffect, useState } from "react";
import { hashHref, record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";

const has = (ctx: UiComponentContext, name: string) => ctx.operations.some((op) => op.name === name);
async function read(ctx: UiComponentContext, name: string, input: object) {
  return has(ctx, name) ? record(await ctx.invoke(name, input, ctx.signal).catch(() => null)) : undefined;
}
function entry(name: string, item: unknown) {
  const row = record(item);
  if (typeof row?.id !== "string") return [];
  const label = row.title ?? row.name ?? row.path;
  const date = typeof row.updatedAt === "string" ? row.updatedAt : "";
  return typeof label === "string" ? [{ label, date, href: hashHref("collection", name, row.id) }] : [];
}
async function list(ctx: UiComponentContext, name: string, input: object = {}) {
  const page = await read(ctx, name, { limit: 5, ...input });
  const items = Array.isArray(page?.items) ? (page.items as unknown[]).flatMap((r) => entry(name, r)) : undefined;
  return { items, badge: typeof page?.total === "number" ? String(page.total) : undefined };
}
async function card(ctx: UiComponentContext, name: string, title: string, input?: object) {
  const { items, badge } = await list(ctx, name, input);
  const emptyMessage = items ? t("empty-section") : t("unavailable-section");
  return { items: items ?? [], badge, emptyMessage, title, name };
}
function titleOf(raw: Awaited<ReturnType<typeof read>>) {
  const preset = record(raw?.preset);
  const title = record(raw?.state)?.title ?? preset?.title;
  return translateDefault(preset?.presentation, "title", typeof title === "string" ? title : t("project-map"));
}
async function milestoneList(ctx: UiComponentContext) {
  const active = await list(ctx, "milestone.list", { where: { status: "active" }, limit: 1 });
  return active.items && !active.items.length ? list(ctx, "milestone.list", { limit: 1 }) : active;
}
async function load(ctx: UiComponentContext) {
  const [raw, events, milestone, ...cards] = await Promise.all([
    read(ctx, "template.state", {}),
    read(ctx, "events.list", { limit: 1 }),
    milestoneList(ctx),
    card(ctx, "use-case.list", t("domains")),
    card(ctx, "adr.list", t("decisions")),
    card(ctx, "open-question.list", t("questions"), { where: { status: "open" } }),
    card(ctx, "file.list", t("files")),
  ]);
  return {
    title: titleOf(raw),
    cards: cards.filter(({ name }) => has(ctx, name)),
    milestone: milestone.items ?? [],
    hasEvents: Array.isArray(events?.items) && events.items.length > 0,
  };
}
type Props = { context: UiComponentContext; data: Awaited<ReturnType<typeof load>> };
function ProjectMap({ context, data }: Props) {
  const Card = context.component("ui.card");
  if (!data.cards.length) return <p className="text-muted">{t("empty-map")}</p>;
  const cards = data.cards.map(({ name, ...c }) => <Card key={name} path={["collection", name]} {...c} />);
  return <div className="home-project-cards">{cards}</div>;
}
function HomePage({ context, data }: Props) {
  const Header = context.component("ui.page-header");
  const Tabs = context.component("ui.tabs");
  const [path = "#", query] = (location.hash || "#").split("?");
  const [tab, select] = useState(new URLSearchParams(query).get("tab") ?? "map");
  const items = [
    { id: "map", label: t("project-map") },
    { id: "changes", label: t("changes") },
    { id: "work", label: t("work") },
  ];
  const onSelect = (id: string) => {
    history.replaceState(history.state, "", `${path}?tab=${id}`);
    select(id);
  };
  return (
    <div className="ui-home-view home-project-map">
      <Header title={data.title} titleScale="project">
        <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      </Header>
      {tab === "map" ? (
        <ProjectMap context={context} data={data} />
      ) : (
        <Activity context={context} data={data} changes={tab === "changes"} />
      )}
    </div>
  );
}
function Activity({ context, data, changes }: Props & { changes: boolean }) {
  const Card = context.component("ui.card");
  if (changes) {
    const items = [...data.cards.flatMap(({ items }) => items), ...data.milestone]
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
  return <Card title={t("work")} items={(has(context, "task.list") ? items : []).concat(data.milestone)} />;
}
export default function HomeView({ context }: UiReactComponentProps) {
  const [data, save] = useState<Props["data"]>();
  useEffect(() => {
    void load(context).then((next) => {
      if (!context.signal.aborted) save(next);
    });
  }, [context]);
  return data ? <HomePage context={context} data={data} /> : <p role="status">{t("loading")}</p>;
}
