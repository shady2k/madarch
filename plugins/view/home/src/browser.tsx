import { useEffect, useMemo, useState } from "react";
import { hashHref, record, type UiBadgeProps, type UiComponentContext } from "@madarch/contract-ui";
import { parseHomeConfig, str, type HomeConfig } from "./config.ts";
import { bodySections, combinedItems, has, loadHome, type CardData, type HomeData, type SectionData } from "./data.ts";
import { label as tKey, t } from "./messages.ts";

type Props = { readonly context: UiComponentContext; readonly config: HomeConfig; readonly data: HomeData };
function readingGroup(
  context: UiComponentContext,
  title: string,
  items: readonly { label: string; href: string; description?: string }[],
  opts: { key?: string; href?: string; emptyMessage?: string } = {},
) {
  const Card = context.component("ui.card");
  return <Card {...opts} variant="reading" className="home-reading-group" title={title} items={items} />;
}
function mapGroup(context: UiComponentContext, c: CardData, limit: number) {
  if (!has(context, c.name)) return null;
  const opts = { key: c.name, href: hashHref("collection", c.name), emptyMessage: c.emptyMessage };
  return readingGroup(context, c.title, c.items.slice(0, limit), opts);
}
function renderSection(context: UiComponentContext, sec: SectionData, limit: number) {
  if (!sec.hasLinks) return sec.cards.map((c) => mapGroup(context, c, limit));
  const items = combinedItems(sec);
  return items.length > 0 ? readingGroup(context, tKey(sec.labelKey), items, { key: sec.key }) : null;
}
function EvidenceBlock({ context, config, data, mode }: Props & { readonly mode: "lead" | "body" }) {
  const rows = mode === "lead" ? data.stmts.lead : data.stmts.body;
  if (!config.ev || !rows.length) return null;
  const [Evidence, Link] = [context.component("ui.evidence-panel"), context.component("ui.statement-link")];
  const sections = Object.fromEntries(Object.entries(config.smap(config.ev.sections)).map(([k, v]) => [k, tKey(v)]));
  const page = str(record(config.ev.input)?.page) ?? "";
  const extra = mode === "body" ? { indexStart: data.stmts.lead.length } : {};
  const ev = { page, Link, bindings: context.props?.evidencePanel, sections, sectionMode: mode, rows, ...extra };
  return <Evidence {...ev} />;
}
function ProjectMap(props: Props) {
  const { context, config, data } = props;
  const body = bodySections(data.sections);
  const footer = data.sections.length > 3 ? data.sections.at(-1) : undefined;
  const split = Math.min(2, Math.ceil(body.length / 2));
  const [left, right] = [body.slice(0, split), body.slice(split)];
  return (
    <div className="flex flex-col gap-[28px]">
      <EvidenceBlock {...props} mode="lead" />
      <div className="grid grid-cols-1 gap-[28px] lg:max-w-[1062px] lg:grid-cols-[minmax(0,625fr)_minmax(0,379fr)] lg:gap-x-[58px]">
        <div className="flex min-w-0 flex-col gap-[28px]">
          <EvidenceBlock {...props} mode="body" />
          {left.map((sec) => renderSection(context, sec, config.displayLimit))}
        </div>
        <div className="flex min-w-0 flex-col gap-[28px]">
          {right.map((sec) => renderSection(context, sec, config.displayLimit))}
        </div>
      </div>
      {footer ? renderSection(context, footer, config.displayLimit) : null}
    </div>
  );
}
function headerOf(context: UiComponentContext, data: HomeData) {
  const label = [data.project?.trim().split(/\s+/)[0], data.rev].filter(Boolean).join(" · ");
  const Badge = label ? context.component<UiBadgeProps>("ui.badge") : null;
  const actions = Badge ? (
    <Badge variant="neutral" className="tabular-nums">
      {label}
    </Badge>
  ) : null;
  return { title: data.project ? t("project-map") : data.title, actions };
}
const homeTabs = () => [
  { id: "map", label: t("project-map") },
  { id: "changes", label: t("changes") },
  { id: "work", label: t("work") },
];

function HomePage(props: Props) {
  const [Header, Tabs] = [props.context.component("ui.page-header"), props.context.component("ui.tabs")];
  const [path = "#", query] = (location.hash || "#").split("?");
  const [tab, select] = useState(new URLSearchParams(query).get("tab") ?? "map");
  const items = homeTabs();
  const onSelect = (id: string) => {
    history.replaceState(history.state, "", `${path}?tab=${id}`);
    select(id);
  };
  const label = items.find((i) => i.id === tab)?.label ?? t("project-map");
  const panel = tab === "map" ? <ProjectMap {...props} /> : <Activity {...props} changes={tab === "changes"} />;
  return (
    <div className="ui-home-view home-project-map">
      <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      <Header titleScale="project" {...headerOf(props.context, props.data)} />
      <div role="tabpanel" aria-label={label}>
        {panel}
      </div>
    </div>
  );
}
function Activity({ context, config, data, changes }: Props & { readonly changes: boolean }) {
  if (!changes) return readingGroup(context, t("work"), data.sections.filter((s) => s.hasLinks).flatMap(combinedItems));
  const items = bodySections(data.sections)
    .flatMap((s) => s.cards.flatMap((c) => c.items))
    .filter((i) => i.date)
    .sort((a, b) => b.date.localeCompare(a.date));
  const evOp = config.evn ? config.strOf(config.evn, "operation") : "";
  if (config.evn && has(context, evOp) && (data.hasEvents || !items.length)) {
    const Events = context.component<{ embedded?: boolean; limit?: number; operation?: string }>("view.events");
    return <Events embedded limit={config.num(config.evn.displayLimit, 20)} operation={evOp} />;
  }
  return readingGroup(context, t("changes"), items, { emptyMessage: t("empty-section") });
}
export default function HomeView({
  context,
  props,
}: {
  readonly context: UiComponentContext;
  readonly props?: unknown;
}) {
  const raw = props ?? context.props;
  const cfgKey = JSON.stringify(raw ?? null);
  const config = useMemo(() => parseHomeConfig(raw), [cfgKey]);
  const [data, save] = useState<HomeData>();
  useEffect(() => {
    void loadHome(context, config).then((next) => {
      if (!context.signal.aborted) save(next);
    });
  }, [context, config]);
  return data ? <HomePage context={context} config={config} data={data} /> : <p role="status">{t("loading")}</p>;
}
