import { fillStatusOperation } from "@madarch/contract-fill";
import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  graphCountTopic,
  graphCountVersion,
  hashHref,
  jsonObject,
  loadQueryHrefs,
  readerRole,
  record,
  resolveRole,
  type UiAlertProps,
  type UiBadgeProps,
  type UiCollectionViewProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiEventsProps,
  type UiPageLoadingProps,
  type UiReaderRoleState,
  type UiReactComponentProps,
  type UiRoleDefinition,
} from "@madarch/contract-ui";
import { num, parseHomeConfig, smap, str, strOf, type HomeConfig } from "./config.ts";
import { bodySections, combinedItems, has, loadHome, type HomeData, type SectionData } from "./data.ts";
import { FirstRun } from "./first-run.tsx";
import { label as tKey, t } from "./messages.ts";

type Props = {
  readonly context: UiComponentContext;
  readonly config: HomeConfig;
  readonly data: HomeData;
  readonly role?: UiRoleDefinition | undefined;
};
const defaultRoleState = (): UiReaderRoleState => ({ role: null, chosen: true });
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
function expandedFor(role: UiRoleDefinition | undefined, sectionKey: string, cardName?: string): boolean | undefined {
  if (!role?.expandSections) return undefined;
  if (role.expandSections.includes(sectionKey)) return true;
  return cardName !== undefined && role.expandSections.includes(cardName);
}
function wrapSection(
  ctx: UiComponentContext,
  key: string,
  label: string,
  open: boolean | undefined,
  body: ReactElement,
) {
  if (open === undefined) return body;
  const Disclosure = ctx.component<UiDisclosureProps>("ui.disclosure");
  return (
    <Disclosure key={`${key}:${String(open)}`} label={label} defaultOpen={open}>
      {body}
    </Disclosure>
  );
}
function renderCard(
  ctx: UiComponentContext,
  card: SectionData["cards"][number],
  sec: SectionData,
  limit: number,
  role?: UiRoleDefinition,
) {
  const opts = {
    key: card.name,
    href: card.href,
    ...(card.unavailable ? { emptyMessage: t("unavailable-section") } : {}),
  };
  const open = expandedFor(role, sec.key, card.name);
  return wrapSection(ctx, card.name, card.title, open, group(ctx, card.title, card.items.slice(0, limit), opts));
}
function renderSec(ctx: UiComponentContext, sec: SectionData, limit: number, role?: UiRoleDefinition) {
  if (!sec.hasLinks) return sec.cards.map((card) => renderCard(ctx, card, sec, limit, role));
  const items = combinedItems(sec);
  if (!items.length) return null;
  const title = tKey(sec.labelKey);
  return wrapSection(ctx, sec.key, title, expandedFor(role, sec.key), group(ctx, title, items, { key: sec.key }));
}
function EvidenceBlock({ context, config, data, mode }: Props & { readonly mode: "lead" | "body" }) {
  const rows = mode === "lead" ? data.stmts.lead : data.stmts.body;
  if (!config.ev || !rows.length) return null;
  const [Evidence, Link] = [context.component("ui.evidence-panel"), context.component("ui.statement-link")];
  const sections = Object.fromEntries(Object.entries(smap(config.ev.sections)).map(([k, v]) => [k, tKey(v)]));
  const extra = mode === "body" ? { indexStart: data.stmts.lead.length } : {};
  const page = str(jsonObject(config.ev.input)?.page) ?? "";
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
            {col.map((sec) => renderSec(context, sec, config.displayLimit, props.role))}
          </div>
        ))}
      </div>
      {footer && (footer.cards.length || footer.links.length)
        ? renderSec(context, footer, config.displayLimit, props.role)
        : null}
    </div>
  );
}
function ActivityCollection({
  context,
  title,
  items,
  emptyDescription,
  emptyAction,
}: {
  context: UiComponentContext;
  title: string;
  items: readonly GroupItem[];
  emptyDescription?: string;
  emptyAction?: NonNullable<UiCollectionViewProps["empty"]>["action"];
}) {
  const Projection = context.component("ui.collection-projection");
  return (
    <Projection
      title={title}
      source={{ entityKind: "page", id: "home" }}
      items={items}
      fields={[{ key: "label", label: title }]}
      empty={{
        title: t("empty-section"),
        ...(emptyDescription ? { description: emptyDescription } : {}),
        ...(emptyAction ? { action: emptyAction } : {}),
      }}
    />
  );
}
function firstWorkLink(config: HomeConfig, context: UiComponentContext) {
  for (const sec of config.sections) {
    for (const item of sec.items) {
      if (item.kind === "link" && has(context, item.operation)) return item;
    }
  }
  return undefined;
}
function useWorkActionHref(
  context: UiComponentContext,
  operation: string | undefined,
  enabled: boolean,
): string | undefined {
  const [href, setHref] = useState<string | undefined>();
  useEffect(() => {
    if (!enabled || !operation) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([context.signal, ctrl.signal]);
    void loadQueryHrefs(context.operations, context.invoke, signal)
      .then((map) => {
        if (!signal.aborted) setHref(map.get(operation));
      })
      .catch(() => undefined);
    return () => {
      ctrl.abort();
    };
  }, [context, operation, enabled]);
  return href;
}
function WorkActivity({ context, config, data }: Pick<Props, "context" | "config" | "data">) {
  const items = data.sections.filter((s) => s.hasLinks).flatMap(combinedItems);
  const link = firstWorkLink(config, context);
  const queryHref = useWorkActionHref(context, link?.operation, items.length === 0);
  const catalogHref = context.pages?.find((page) => page.pageId === "catalog")?.href ?? hashHref("catalog");
  const action =
    queryHref && link
      ? { label: tKey(link.labelKey), href: queryHref }
      : { label: t("start-catalog"), href: catalogHref };
  return (
    <ActivityCollection
      context={context}
      title={t("work")}
      items={items}
      emptyDescription={t("empty-work-description")}
      emptyAction={action}
    />
  );
}
function Activity({ context, config, data, changes }: Props & { readonly changes: boolean }) {
  if (!changes) return <WorkActivity context={context} config={config} data={data} />;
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
function RolePrompt({ context }: { readonly context: UiComponentContext }): ReactElement | null {
  if (!context.roles || !context.hasReactComponent?.("ui.reader-role-switcher")) return null;
  const Switcher = context.component("ui.reader-role-switcher");
  return <Switcher variant="first-visit" />;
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
  const headerTitle = tab === "map" ? (data.project ? t("project-map") : data.title) : label;
  return (
    <div className="ui-home-view home-project-map">
      <RolePrompt context={context} />
      <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      <Header titleScale="project" title={headerTitle} actions={actions} />
      <div role="tabpanel" aria-label={label}>
        {tab === "map" ? <MapPanel {...props} /> : <Activity {...props} changes={tab === "changes"} />}
      </div>
    </div>
  );
}
export default function HomeView({ context, props }: UiReactComponentProps) {
  const raw = props ?? context.props;
  const config = useMemo(() => parseHomeConfig(raw), [JSON.stringify(raw ?? null)]);
  const roleState = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultRoleState);
  const role = context.roles ? resolveRole(context.roles, roleState.role) : undefined;
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  const state = useHomeData(context, config);
  return state ? (
    <HomePage context={context} config={config} {...state} role={role} />
  ) : (
    <PageLoading label={t("loading")} variant="strip" />
  );
}

function useHomeData(context: UiComponentContext, config: ReturnType<typeof parseHomeConfig>) {
  const [state, save] = useState<{ data: HomeData; running: boolean }>();
  const { invoke, signal } = context;
  useEffect(() => {
    const controller = new AbortController();
    const scoped = { ...context, signal: AbortSignal.any([signal, controller.signal]) };
    let live: ReturnType<typeof record>;
    let generation = 0;
    async function update() {
      const current = ++generation;
      const [next, fill] = await Promise.all([
        loadHome(scoped, config, live),
        has(scoped, fillStatusOperation.name)
          ? fillStatusOperation
              .call({ invoke: (name, input) => invoke(name, input, scoped.signal) }, {})
              .catch(() => null)
          : null,
      ]);
      if (scoped.signal.aborted || current !== generation) return;
      save({ data: next, running: fill?.running === true });
    }
    const off = context.subscribeEvent?.(graphCountTopic, graphCountVersion, (payload) => {
      const event = record(payload);
      if (typeof event?.revision !== "string") return;
      live = record(event.counts);
      if (live) void update();
    });
    const offFill = context.subscribeEvent?.("fill.changed", "1.0.0", () => {
      void update();
    });
    void update();
    return () => {
      offFill?.();
      off?.();
      controller.abort();
    };
  }, [context, config, invoke, signal]);
  return state;
}
