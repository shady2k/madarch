import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  readerRole,
  record,
  resolveRole,
  type UiBadgeProps,
  type UiComponentContext,
  type UiDisclosureProps,
  type UiEventsProps,
  type UiReaderRoleState,
  type UiRoleDefinition,
} from "@madarch/contract-ui";
import { num, parseHomeConfig, smap, str, strOf, type HomeConfig } from "./config.ts";
import { bodySections, combinedItems, has, loadHome, type HomeData, type SectionData } from "./data.ts";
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
function group(ctx: UiComponentContext, title: string | undefined, items: readonly GroupItem[], opts: GroupOpts = {}) {
  const { key, ...cardOpts } = opts;
  const Card = ctx.component("ui.card");
  return (
    <Card
      key={key}
      {...cardOpts}
      {...(title ? { title } : {})}
      variant="reading"
      className="home-reading-group"
      items={items}
    />
  );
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
    <Disclosure key={key} label={label} defaultOpen={open}>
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
  if (!has(ctx, card.name)) return null;
  const open = expandedFor(role, sec.key, card.name);
  const opts = { key: card.name, href: card.href, emptyMessage: card.emptyMessage };
  return wrapSection(
    ctx,
    card.name,
    card.title,
    open,
    group(ctx, open === undefined ? card.title : undefined, card.items.slice(0, limit), opts),
  );
}
function renderSec(ctx: UiComponentContext, sec: SectionData, limit: number, role?: UiRoleDefinition) {
  if (!sec.hasLinks) return sec.cards.map((card) => renderCard(ctx, card, sec, limit, role));
  const items = combinedItems(sec);
  if (!items.length) return null;
  const title = tKey(sec.labelKey);
  const open = expandedFor(role, sec.key);
  return wrapSection(
    ctx,
    sec.key,
    title,
    open,
    group(ctx, open === undefined ? title : undefined, items, { key: sec.key }),
  );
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
  const body = bodySections(data.sections);
  const footer = data.sections.length > 3 ? data.sections.at(-1) : undefined;
  const split = Math.min(2, Math.ceil(body.length / 2));
  const render = (sec: SectionData) => renderSec(context, sec, config.displayLimit, props.role);
  return (
    <div className="flex flex-col gap-[28px]">
      <EvidenceBlock {...props} mode="lead" />
      <div className="grid grid-cols-1 gap-[28px] lg:max-w-[1062px] lg:grid-cols-[minmax(0,625fr)_minmax(0,379fr)] lg:gap-x-[58px]">
        {[body.slice(0, split), body.slice(split)].map((col, idx) => (
          <div key={idx} className="flex min-w-0 flex-col gap-[28px]">
            {idx === 0 ? <EvidenceBlock {...props} mode="body" /> : null}
            {col.map(render)}
          </div>
        ))}
      </div>
      {footer ? render(footer) : null}
    </div>
  );
}
function Activity({ context, config, data, changes }: Props & { readonly changes: boolean }) {
  if (!changes) return group(context, t("work"), data.sections.filter((s) => s.hasLinks).flatMap(combinedItems));
  const items = bodySections(data.sections)
    .flatMap((s) => s.cards.flatMap((c) => c.items))
    .filter((i) => i.date)
    .sort((a, b) => b.date.localeCompare(a.date));
  const evOp = config.evn ? strOf(config.evn, "operation") : "";
  if (config.evn && has(context, evOp) && (data.hasEvents || !items.length)) {
    const Events = context.component<UiEventsProps>("page.events");
    return <Events embedded limit={num(config.evn.displayLimit, 20)} operation={evOp} />;
  }
  return group(context, t("changes"), items, { emptyMessage: t("empty-section") });
}
function rolePrompt(context: UiComponentContext, config: HomeConfig) {
  if (!config.roles || !context.hasReactComponent?.("ui.reader-role-switcher")) return null;
  const Switcher = context.component("ui.reader-role-switcher");
  return <Switcher variant="first-visit" roles={config.roles} />;
}

function HomePage(props: Props) {
  const { context, data } = props;
  const prompt = rolePrompt(context, props.config);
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
      {prompt}
      <Tabs activeId={tab} label={t("project-map")} items={items} onSelect={onSelect} />
      <Header titleScale="project" title={data.project ? t("project-map") : data.title} actions={actions} />
      <div role="tabpanel" aria-label={label}>
        {tab === "map" ? <ProjectMap {...props} /> : <Activity {...props} changes={tab === "changes"} />}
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
  const roleState = useSyncExternalStore(readerRole.subscribe, readerRole.read, defaultRoleState);
  const role = config.roles ? resolveRole(config.roles, roleState.role) : undefined;
  const [data, save] = useState<HomeData>();
  useEffect(() => {
    void loadHome(context, config).then((next) => {
      if (!context.signal.aborted) save(next);
    });
  }, [context, config]);
  return data ? (
    <HomePage context={context} config={config} data={data} role={role} />
  ) : (
    <p role="status">{t("loading")}</p>
  );
}
