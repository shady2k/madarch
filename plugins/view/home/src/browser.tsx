import { useEffect, useState } from "react";
import type { UiComponentContext, UiReactComponentProps } from "@madarch/contract-ui";
import { has, loadHome, workItems, type CardData, type HomeData } from "./data.ts";
import { t } from "./messages.ts";

type Props = { readonly context: UiComponentContext; readonly data: HomeData };

function ProjectMap({ context, data }: Props) {
  const [Card, Evidence, Link] = [
    context.component("ui.card"),
    context.component("ui.evidence-panel"),
    context.component("ui.statement-link"),
  ];
  const ev = {
    page: "home",
    Link,
    sections: { architecture: t("architecture"), kernel: t("architecture"), storage: t("storage") },
  };
  const mapCard = (c: CardData | undefined) => {
    if (!c || !has(context, c.name)) return null;
    const { name, items, ...rest } = c;
    return <Card key={name} variant="map" path={["collection", name]} items={items.slice(0, 5)} {...rest} />;
  };
  const work = workItems(context, data);
  return (
    <div className="flex flex-col gap-[28px]">
      {data.stmts.lead.length > 0 && <Evidence {...ev} sectionMode="lead" rows={data.stmts.lead} />}
      <div className="grid grid-cols-1 gap-[28px] lg:max-w-[1062px] lg:grid-cols-[minmax(0,625fr)_minmax(0,379fr)] lg:gap-x-[58px]">
        <div className="flex min-w-0 flex-col gap-[28px]">
          {data.stmts.body.length > 0 && (
            <Evidence {...ev} sectionMode="body" rows={data.stmts.body} indexStart={data.stmts.lead.length} />
          )}
          {data.arch.map(mapCard)}
          {mapCard(data.domains)}
        </div>
        <div className="flex min-w-0 flex-col gap-[28px]">
          {mapCard(data.decisions)}
          {mapCard(data.questions)}
          {work.length > 0 && <Card variant="map" title={t("work")} items={work} />}
        </div>
      </div>
      {mapCard(data.files)}
    </div>
  );
}

function HeaderActions({ project, rev }: { readonly project?: string; readonly rev?: string }) {
  if (!project && !rev) return null;
  return (
    <span className="flex flex-wrap items-center gap-2 text-meta text-muted tabular-nums">
      {project}
      {rev && <code className="font-mono">{rev}</code>}
    </span>
  );
}

function HomeHeader({ data }: { readonly data: HomeData }) {
  const title = data.project ? t("project-map") : data.title;
  return {
    title,
    actions: (
      <HeaderActions {...(data.project ? { project: data.project } : {})} {...(data.rev ? { rev: data.rev } : {})} />
    ),
  };
}

function HomePage({ context, data }: Props) {
  const [Header, Tabs] = [context.component("ui.page-header"), context.component("ui.tabs")];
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
  const label = items.find((i) => i.id === tab)?.label ?? t("project-map");
  const body =
    tab === "map" ? (
      <ProjectMap context={context} data={data} />
    ) : (
      <Activity context={context} data={data} changes={tab === "changes"} />
    );
  return (
    <div className="ui-home-view home-project-map">
      <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      <Header titleScale="project" {...HomeHeader({ data })} />
      <div role="tabpanel" aria-label={label}>
        {body}
      </div>
    </div>
  );
}

function Activity({ context, data, changes }: Props & { readonly changes: boolean }) {
  const Card = context.component("ui.card");
  if (!changes) return <Card variant="map" title={t("work")} items={workItems(context, data)} />;
  const all = [...data.arch, data.domains, data.decisions, data.questions].flatMap((c) => c.items);
  const items = [...all, ...data.milestone].filter((i) => i.date).sort((a, b) => b.date.localeCompare(a.date));
  if (has(context, "events.list") && (data.hasEvents || !items.length)) {
    const Events = context.component<{ readonly embedded?: boolean; readonly limit?: number }>("view.events");
    return <Events embedded limit={20} />;
  }
  return <Card title={t("changes")} items={items} />;
}

export default function HomeView({ context }: UiReactComponentProps) {
  const [data, save] = useState<HomeData>();
  useEffect(() => {
    void loadHome(context).then((next) => {
      if (!context.signal.aborted) save(next);
    });
  }, [context]);
  return data ? <HomePage context={context} data={data} /> : <p role="status">{t("loading")}</p>;
}
