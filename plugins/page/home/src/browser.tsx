import { useEffect, useMemo, useState } from "react";
import {
  record,
  staticCollection,
  text,
  type UiCollectionViewProps,
  type UiAlertProps,
  type UiBadgeProps,
  type UiComponentContext,
  type UiEventsProps,
} from "@madarch/contract-ui";
import { num, parseHomeConfig, smap, str, strOf, type HomeConfig } from "./config.ts";
import { bodySections, combinedItems, has, loadHome, type HomeData, type SectionData } from "./data.ts";
import { FirstRun } from "./first-run.tsx";
import { label as tKey, t } from "./messages.ts";

type Props = { readonly context: UiComponentContext; readonly config: HomeConfig; readonly data: HomeData };
type GroupItem = { label: string; href: string; description?: string };
type GroupOpts = { key?: string; href?: string; emptyMessage?: string };
const badgeOf = (d: HomeData) => [d.project?.trim().split(/\s+/)[0], d.rev].filter(Boolean).join(" · ");
const tabIds = ["map", "changes", "work"] as const;
const hashBase = () => (location.hash || "#").split("?")[0] ?? "#";
const initialTab = () => new URLSearchParams((location.hash || "#").split("?")[1]).get("tab") ?? "map";
function group(ctx: UiComponentContext, title: string, items: readonly GroupItem[], opts: GroupOpts = {}) {
  const Card = ctx.component("ui.card");
  return <Card {...opts} variant="reading" className="home-reading-group" title={title} items={items} />;
}
function renderSec(ctx: UiComponentContext, sec: SectionData, limit: number) {
  if (!sec.hasLinks) {
    return sec.cards.map((c) =>
      group(ctx, c.title, c.items.slice(0, limit), {
        key: c.name,
        href: c.href,
        ...(c.unavailable ? { emptyMessage: t("unavailable-section") } : {}),
      }),
    );
  }
  const items = combinedItems(sec);
  return items.length ? group(ctx, tKey(sec.labelKey), items, { key: sec.key }) : null;
}
function EvidenceBlock({ context, config, data, mode }: Props & { readonly mode: "lead" | "body" }) {
  const rows = mode === "lead" ? data.stmts.lead : data.stmts.body;
  if (!config.ev || !rows.length) return null;
  const [Evidence, Link] = [context.component("ui.evidence-panel"), context.component("ui.statement-link")];
  const sections = Object.fromEntries(Object.entries(smap(config.ev.sections)).map(([k, v]) => [k, tKey(v)]));
  const extra = mode === "body" ? { indexStart: data.stmts.lead.length } : {};
  const page = str(record(config.ev.input)?.page) ?? "";
  return (
    <Evidence
      page={page}
      Link={Link}
      bindings={context.props?.evidencePanel}
      sections={sections}
      sectionMode={mode}
      rows={rows}
      {...extra}
    />
  );
}
function ProjectMap(props: Props) {
  const { context, config, data } = props;
  const body = bodySections(data.sections).filter((s) => s.links.length || s.cards.length);
  const footer = data.sections.length > 3 ? data.sections.at(-1) : undefined;
  const split = Math.min(2, Math.ceil(body.length / 2));
  return (
    <div className="flex flex-col gap-[28px]">
      <EvidenceBlock {...props} mode="lead" />
      <div className="grid grid-cols-1 gap-[28px] lg:max-w-[1062px] lg:grid-cols-[minmax(0,625fr)_minmax(0,379fr)] lg:gap-x-[58px]">
        {[body.slice(0, split), body.slice(split)].map((col, idx) => (
          <div key={idx} className="flex min-w-0 flex-col gap-[28px]">
            {idx === 0 ? <EvidenceBlock {...props} mode="body" /> : null}
            {col.map((sec) => renderSec(context, sec, config.displayLimit))}
          </div>
        ))}
      </div>
      {footer && (footer.cards.length || footer.links.length) ? renderSec(context, footer, config.displayLimit) : null}
    </div>
  );
}
function ActivityCollection({
  context,
  title,
  items,
}: {
  context: UiComponentContext;
  title: string;
  items: readonly GroupItem[];
}) {
  const Collection = context.component<UiCollectionViewProps>("ui.collection-view");
  const Header = context.component("ui.page-header");
  const rows = items.map(({ label, href, description }, index) => ({
    id: `${href}:${String(index)}`,
    label,
    href,
    description: description ?? "",
  }));
  return (
    <>
      <Header variant="section" title={title} />
      <Collection
        {...staticCollection({ entityKind: "page", id: "home" }, rows, [{ key: "label", label: title }])}
        empty={{ title: t("empty-section") }}
        rowControls={(row) => ({ href: text(row.href), subtitle: text(row.description) })}
      />
    </>
  );
}
function Activity({ context, config, data, changes }: Props & { readonly changes: boolean }) {
  if (!changes)
    return (
      <ActivityCollection
        context={context}
        title={t("work")}
        items={data.sections.filter((s) => s.hasLinks).flatMap(combinedItems)}
      />
    );
  const items = bodySections(data.sections)
    .flatMap((s) => s.cards.flatMap((c) => c.items))
    .filter((i) => i.date)
    .sort((a, b) => b.date.localeCompare(a.date));
  const evOp = config.evn ? strOf(config.evn, "operation") : "";
  if (config.evn && has(context, evOp) && (data.hasEvents || !items.length)) {
    const Events = context.component<UiEventsProps>("page.events");
    return <Events embedded limit={num(config.evn.displayLimit, 20)} operation={evOp} />;
  }
  return <ActivityCollection context={context} title={t("changes")} items={items} />;
}
function FillProgress({ context }: { readonly context: UiComponentContext }) {
  const Alert = context.component<UiAlertProps>("ui.alert");
  return (
    <Alert title={t("fill-progress-title")} data-testid="fill-progress">
      {t("fill-progress-description")}
    </Alert>
  );
}
function MapPanel(props: Props & { readonly running: boolean }) {
  if (!props.data.empty) return <ProjectMap {...props} />;
  return props.running ? <FillProgress context={props.context} /> : <FirstRun context={props.context} />;
}
function HomePage(props: Props & { readonly running: boolean }) {
  const { context, data } = props;
  const [Header, Tabs, Badge] = [
    context.component("ui.page-header"),
    context.component("ui.tabs"),
    context.component<UiBadgeProps>("ui.badge"),
  ];
  const [tab, select] = useState(initialTab);
  const items = tabIds.map((id) => ({ id, label: t(id === "map" ? "project-map" : id) }));
  const onSelect = (id: string) => {
    history.replaceState(history.state, "", `${hashBase()}?tab=${id}`);
    select(id);
  };
  const badge = badgeOf(data);
  const actions = badge ? (
    <Badge variant="neutral" className="tabular-nums">
      {badge}
    </Badge>
  ) : null;
  const label = items.find((i) => i.id === tab)?.label ?? t("project-map");
  return (
    <div className="ui-home-view home-project-map">
      <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      <Header titleScale="project" title={data.project ? t("project-map") : data.title} actions={actions} />
      <div role="tabpanel" aria-label={label}>
        {tab === "map" ? <MapPanel {...props} /> : <Activity {...props} changes={tab === "changes"} />}
      </div>
    </div>
  );
}
export default function HomeView({
  context,
  props,
}: {
  readonly context: UiComponentContext;
  readonly props?: unknown;
}) {
  const raw = props ?? context.props;
  const config = useMemo(() => parseHomeConfig(raw), [JSON.stringify(raw ?? null)]);
  const state = useHomeData(context, config);
  return state ? <HomePage context={context} config={config} {...state} /> : <p role="status">{t("loading")}</p>;
}

function useHomeData(context: UiComponentContext, config: ReturnType<typeof parseHomeConfig>) {
  const [state, save] = useState<{ data: HomeData; running: boolean }>();
  const { invoke, signal } = context;
  useEffect(() => {
    const controller = new AbortController();
    const scoped = { ...context, signal: AbortSignal.any([signal, controller.signal]) };
    let live: ReturnType<typeof record>;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function update() {
      const current = ++generation;
      clearTimeout(timer);
      const [next, fill] = await Promise.all([
        loadHome(scoped, config, live),
        has(scoped, "fill.status") ? invoke("fill.status", {}, scoped.signal).catch(() => null) : null,
      ]);
      if (scoped.signal.aborted || current !== generation) return;
      save({ data: next, running: record(fill)?.running === true });
      if (next.empty && !live) {
        timer = setTimeout(() => {
          void update();
        }, 2_000);
        if (typeof timer === "object") timer.unref();
      }
    }
    const off = context.subscribeEvent?.("graph.counts.live", "1.0.0", (payload) => {
      const event = record(payload);
      if (typeof event?.revision !== "string") return;
      live = record(event.counts);
      if (live) void update();
    });
    void update();
    return () => {
      off?.();
      controller.abort();
      clearTimeout(timer);
    };
  }, [context, config, invoke, signal]);
  return state;
}
