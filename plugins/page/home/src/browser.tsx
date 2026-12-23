import { useEffect, useMemo, useState } from "react";
import { record, type UiBadgeProps, type UiComponentContext, type UiEventsProps } from "@madarch/contract-ui";
import { num, parseHomeConfig, smap, str, strOf, type HomeConfig } from "./config.ts";
import { bodySections, combinedItems, has, loadHome, type HomeData, type SectionData } from "./data.ts";
import { label as tKey, t } from "./messages.ts";

type Props = { readonly context: UiComponentContext; readonly config: HomeConfig; readonly data: HomeData };
type GroupItem = { label: string; href: string; description?: string };

function readingGroup(ctx: UiComponentContext, title: string, items: readonly GroupItem[], opts: { key?: string; href?: string; emptyMessage?: string } = {}) {
  const Card = ctx.component("ui.card");
  return <Card {...opts} variant="reading" className="home-reading-group" title={title} items={items} />;
}

function renderSection(ctx: UiComponentContext, sec: SectionData, limit: number) {
  if (!sec.hasLinks) {
    return sec.cards.map((c) =>
      has(ctx, c.name) ? readingGroup(ctx, c.title, c.items.slice(0, limit), { key: c.name, href: c.href, emptyMessage: c.emptyMessage }) : null,
    );
  }
  const items = combinedItems(sec);
  return items.length > 0 ? readingGroup(ctx, tKey(sec.labelKey), items, { key: sec.key }) : null;
}

function EvidenceBlock({ context, config, data, mode }: Props & { readonly mode: "lead" | "body" }) {
  const rows = mode === "lead" ? data.stmts.lead : data.stmts.body;
  if (!config.ev || !rows.length) return null;
  const [Evidence, Link] = [context.component("ui.evidence-panel"), context.component("ui.statement-link")];
  const sections = Object.fromEntries(Object.entries(smap(config.ev.sections)).map(([k, v]) => [k, tKey(v)]));
  const page = str(record(config.ev.input)?.page) ?? "";
  const extra = mode === "body" ? { indexStart: data.stmts.lead.length } : {};
  return <Evidence page={page} Link={Link} bindings={context.props?.evidencePanel} sections={sections} sectionMode={mode} rows={rows} {...extra} />;
}

function ProjectMap(props: Props) {
  const { context, config, data } = props;
  const body = bodySections(data.sections);
  const footer = data.sections.length > 3 ? data.sections.at(-1) : undefined;
  const split = Math.min(2, Math.ceil(body.length / 2));
  const cols = [body.slice(0, split), body.slice(split)];
  return (
    <div className="flex flex-col gap-[28px]">
      <EvidenceBlock {...props} mode="lead" />
      <div className="grid grid-cols-1 gap-[28px] lg:max-w-[1062px] lg:grid-cols-[minmax(0,625fr)_minmax(0,379fr)] lg:gap-x-[58px]">
        {cols.map((col, idx) => (
          <div key={idx} className="flex min-w-0 flex-col gap-[28px]">
            {idx === 0 ? <EvidenceBlock {...props} mode="body" /> : null}
            {col.map((sec) => renderSection(context, sec, config.displayLimit))}
          </div>
        ))}
      </div>
      {footer ? renderSection(context, footer, config.displayLimit) : null}
    </div>
  );
}

function Activity({ context, config, data, changes }: Props & { readonly changes: boolean }) {
  if (!changes) return readingGroup(context, t("work"), data.sections.filter((s) => s.hasLinks).flatMap(combinedItems));
  const items = bodySections(data.sections).flatMap((s) => s.cards.flatMap((c) => c.items)).filter((i) => i.date).sort((a, b) => b.date.localeCompare(a.date));
  const evOp = config.evn ? strOf(config.evn, "operation") : "";
  if (config.evn && has(context, evOp) && (data.hasEvents || !items.length)) {
    const Events = context.component<UiEventsProps>("page.events");
    return <Events embedded limit={num(config.evn.displayLimit, 20)} operation={evOp} />;
  }
  return readingGroup(context, t("changes"), items, { emptyMessage: t("empty-section") });
}

function HomePage(props: Props) {
  const { context, data } = props;
  const [Header, Tabs, Badge] = [context.component("ui.page-header"), context.component("ui.tabs"), context.component<UiBadgeProps>("ui.badge")];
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
  const badge = [data.project?.trim().split(/\s+/)[0], data.rev].filter(Boolean).join(" · ");
  const actions = badge ? <Badge variant="neutral" className="tabular-nums">{badge}</Badge> : null;
  const label = items.find((i) => i.id === tab)?.label ?? t("project-map");
  return (
    <div className="ui-home-view home-project-map">
      <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      <Header titleScale="project" title={data.project ? t("project-map") : data.title} actions={actions} />
      <div role="tabpanel" aria-label={label}>
        {tab === "map" ? <ProjectMap {...props} /> : <Activity {...props} changes={tab === "changes"} />}
      </div>
    </div>
  );
}

export default function HomeView({ context, props }: { readonly context: UiComponentContext; readonly props?: unknown }) {
  const raw = props ?? context.props;
  const config = useMemo(() => parseHomeConfig(raw), [JSON.stringify(raw ?? null)]);
  const [data, save] = useState<HomeData>();
  useEffect(() => {
    void loadHome(context, config).then((next) => {
      if (!context.signal.aborted) save(next);
    });
  }, [context, config]);
  return data ? <HomePage context={context} config={config} data={data} /> : <p role="status">{t("loading")}</p>;
}
