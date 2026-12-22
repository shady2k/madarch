import { useEffect, useState } from "react";
import { hashHref, type UiBadgeProps, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { has, loadHome, workItems, type CardData, type HomeData } from "./data.ts";
import { t } from "./messages.ts";

type Props = { readonly context: UiComponentContext; readonly data: HomeData };

function readingGroup(
  context: UiComponentContext,
  title: string,
  items: readonly { readonly label: string; readonly href: string; readonly description?: string }[],
  opts?: { readonly key?: string; readonly href?: string; readonly emptyMessage?: string },
) {
  const Card = context.component("ui.card");
  return (
    <Card
      {...(opts?.key ? { key: opts.key } : {})}
      variant="reading"
      className="home-reading-group"
      title={title}
      {...(opts?.href ? { href: opts.href } : {})}
      items={items}
      {...(opts?.emptyMessage ? { emptyMessage: opts.emptyMessage } : {})}
    />
  );
}

function mapGroup(context: UiComponentContext, c: CardData | undefined) {
  if (!c || !has(context, c.name)) return null;
  return readingGroup(context, c.title, c.items.slice(0, 5), {
    key: c.name,
    href: hashHref("collection", c.name),
    emptyMessage: c.emptyMessage,
  });
}

function ProjectMap({ context, data }: Props) {
  const Evidence = context.component("ui.evidence-panel");
  const Link = context.component("ui.statement-link");
  const ev = {
    page: "home",
    Link,
    bindings: context.props?.evidencePanel,
    sections: { architecture: t("architecture"), kernel: t("architecture"), storage: t("storage") },
  };
  const group = (c: CardData | undefined) => mapGroup(context, c);
  const work = workItems(context, data);
  return (
    <div className="flex flex-col gap-[28px]">
      {data.stmts.lead.length > 0 && <Evidence {...ev} sectionMode="lead" rows={data.stmts.lead} />}
      <div className="grid grid-cols-1 gap-[28px] lg:max-w-[1062px] lg:grid-cols-[minmax(0,625fr)_minmax(0,379fr)] lg:gap-x-[58px]">
        <div className="flex min-w-0 flex-col gap-[28px]">
          {data.stmts.body.length > 0 && (
            <Evidence {...ev} sectionMode="body" rows={data.stmts.body} indexStart={data.stmts.lead.length} />
          )}
          {data.arch.map(group)}
          {group(data.domains)}
        </div>
        <div className="flex min-w-0 flex-col gap-[28px]">
          {group(data.decisions)}
          {group(data.questions)}
          {work.length > 0 && readingGroup(context, t("work"), work)}
        </div>
      </div>
      {group(data.files)}
    </div>
  );
}

function HeaderActions({
  context,
  project,
  rev,
}: {
  readonly context: UiComponentContext;
  readonly project?: string;
  readonly rev?: string;
}) {
  if (!project && !rev) return null;
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const shortProject = project?.trim().split(/\s+/)[0];
  const label = [shortProject, rev].filter(Boolean).join(" · ");
  return (
    <Badge variant="neutral" className="tabular-nums">
      {label}
    </Badge>
  );
}

function HomeHeader({ context, data }: Props) {
  const title = data.project ? t("project-map") : data.title;
  return {
    title,
    actions: (
      <HeaderActions
        context={context}
        {...(data.project ? { project: data.project } : {})}
        {...(data.rev ? { rev: data.rev } : {})}
      />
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
      <Header titleScale="project" {...HomeHeader({ context, data })} />
      <div role="tabpanel" aria-label={label}>
        {body}
      </div>
    </div>
  );
}

function Activity({ context, data, changes }: Props & { readonly changes: boolean }) {
  if (!changes) return readingGroup(context, t("work"), workItems(context, data));
  const all = [...data.arch, data.domains, data.decisions, data.questions].flatMap((c) => c.items);
  const items = [...all, ...data.milestone].filter((i) => i.date).sort((a, b) => b.date.localeCompare(a.date));
  if (has(context, "events.list") && (data.hasEvents || !items.length)) {
    const Events = context.component<{ readonly embedded?: boolean; readonly limit?: number }>("view.events");
    return <Events embedded limit={20} />;
  }
  return readingGroup(context, t("changes"), items, { emptyMessage: t("empty-section") });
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
