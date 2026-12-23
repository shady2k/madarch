import { translateDefault } from "@madarch/contract-i18n";
import { hashHref, loadQueryHrefs, objectHrefForOperation, record, type UiComponentContext } from "@madarch/contract-ui";
import { str, type HomeConfig, type HomeSectionConfig, type ListItem, type Row } from "./config.ts";
import { label as tKey, t } from "./messages.ts";

type Stmt = { id: string; text: string; entity: Row; outgoing: readonly unknown[] };
type Item = { label: string; description?: string; date: string; href: string };
export type CardData = { name: string; title: string; href: string; items: Item[]; emptyMessage: string };
export type SectionData = {
  key: string;
  labelKey: string;
  hasLinks: boolean;
  links: { label: string; href: string }[];
  cards: CardData[];
};
export const has = (ctx: UiComponentContext, name: string) => ctx.operations.some((op) => op.name === name);
const read = async (ctx: UiComponentContext, name: string, input: object) =>
  has(ctx, name) ? record(await ctx.invoke(name, input, ctx.signal).catch(() => null)) : undefined;
const optRead = (ctx: UiComponentContext, r: Row | undefined, cfg: HomeConfig) =>
  r ? read(ctx, cfg.strOf(r, "operation"), record(r.input) ?? {}) : Promise.resolve(undefined);
const firstStr = (row: Row | undefined, keys: readonly string[]) =>
  keys.map((k) => str(row?.[k])).find((v): v is string => v !== undefined);
function entryHref(ctx: UiComponentContext, name: string, row: Row | undefined): string | undefined {
  return typeof row?.id === "string" ? objectHrefForOperation(ctx.operations, name, row.id) : undefined;
}
function entry(ctx: UiComponentContext, name: string, raw: unknown, cfg: HomeConfig): Item[] {
  const row = record(raw);
  const label = firstStr(row, cfg.titleFields);
  const href = entryHref(ctx, name, row);
  if (!row || !label || !href) return [];
  const d = firstStr(row, cfg.summaryFields);
  const date = cfg.dateField ? (str(row[cfg.dateField]) ?? "") : "";
  return [{ label, date, href, ...(d && d !== label ? { description: d } : {}) }];
}
async function list(ctx: UiComponentContext, name: string, cfg: HomeConfig, input: object = {}) {
  const page = await read(ctx, name, input);
  return Array.isArray(page?.items) ? (page.items as unknown[]).flatMap((r) => entry(ctx, name, r, cfg)) : undefined;
}
function linkHref(op: string, q: Readonly<Record<string, string>>, queryHrefs: ReadonlyMap<string, string>) {
  const base = queryHrefs.get(op) ?? hashHref("catalog");
  const qs = new URLSearchParams(q).toString();
  return qs ? `${base}?${qs}` : base;
}
async function loadCard(
  ctx: UiComponentContext,
  item: ListItem,
  cfg: HomeConfig,
  title: string,
  queryHrefs: ReadonlyMap<string, string>,
) {
  const { operation: name, input, fallbackInput } = item;
  const p = await list(ctx, name, cfg, input);
  const items = p && !p.length && fallbackInput ? await list(ctx, name, cfg, fallbackInput) : p;
  return {
    name,
    title,
    href: queryHrefs.get(name) ?? hashHref("catalog"),
    items: items ?? [],
    emptyMessage: items ? t("empty-section") : t("unavailable-section"),
  };
}
async function loadSection(
  ctx: UiComponentContext,
  sec: HomeSectionConfig,
  cfg: HomeConfig,
  queryHrefs: ReadonlyMap<string, string>,
): Promise<SectionData> {
  const hasLinks = sec.items.some((i) => i.kind === "link");
  const links = sec.items.flatMap((i) =>
    i.kind === "link" && has(ctx, i.operation)
      ? [{ label: tKey(i.labelKey), href: linkHref(i.operation, i.query, queryHrefs) }]
      : [],
  );
  const listItems = sec.items.filter((i): i is ListItem => i.kind === "list" && has(ctx, i.operation));
  const multi = !hasLinks && listItems.length > 1;
  const fallback = tKey(sec.labelKey);
  const titleFor = (op: string) =>
    (multi ? ctx.operations.find((o) => o.name === op)?.collection?.label : undefined) ?? fallback;
  return {
    key: sec.key,
    labelKey: sec.labelKey,
    hasLinks,
    links,
    cards: await Promise.all(listItems.map((i) => loadCard(ctx, i, cfg, titleFor(i.operation), queryHrefs))),
  };
}
function parseStmt(raw: unknown, field: string): Stmt | undefined {
  const [r, e] = [record(raw), record(record(raw)?.entity)];
  const body = e?.[field];
  if (!e || typeof e.id !== "string" || typeof body !== "string") return undefined;
  return { id: e.id, text: body, entity: e, outgoing: Array.isArray(r?.outgoing) ? r.outgoing : [] };
}
async function readStmts(ctx: UiComponentContext, cfg: HomeConfig) {
  const ev = cfg.ev;
  if (!ev) return { lead: [], body: [] };
  const items = (await optRead(ctx, ev, cfg))?.items;
  const [field, secField, sec] = [cfg.strOf(ev, "textField"), cfg.strOf(ev, "sectionField"), cfg.strOf(ev, "section")];
  const all = Array.isArray(items) ? items.flatMap((x) => parseStmt(x, field) ?? []) : [];
  const isLead = (s: Stmt) => !str(s.entity[secField]) || s.entity[secField] === sec;
  return { lead: all.filter(isLead), body: all.filter((s) => !isLead(s)) };
}
const titleKey = (tpl: Row | undefined, cfg: HomeConfig) => (tpl ? cfg.strOf(tpl, "titleField") : "");
function titleOf(raw: Row | undefined, cfg: HomeConfig) {
  const key = titleKey(cfg.template, cfg);
  if (!key) return t("project-map");
  const [state, preset] = [record(raw?.state) ?? {}, record(raw?.preset) ?? {}];
  const val = state[key] ?? preset[key];
  return translateDefault(preset.presentation, key, typeof val === "string" ? val : t("project-map"));
}
function readRev(r0: Row | undefined, rev: Row | undefined, cfg: HomeConfig) {
  if (!rev) return undefined;
  const snap = firstStr(r0, [cfg.strOf(rev, "snapshotField")]);
  return snap?.slice(0, cfg.num(rev.snapshotLength, 7)) ?? firstStr(r0, [cfg.strOf(rev, "branchField")]);
}
function projectMeta(ws: Row | undefined, src: Row | undefined, cfg: HomeConfig) {
  const r0 = record(Array.isArray(src?.items) ? (src.items as unknown[])[0] : undefined);
  const wsName = cfg.ws
    ? firstStr(record(ws?.[cfg.strOf(cfg.ws, "select")]), [cfg.strOf(cfg.ws, "titleField")])
    : undefined;
  return {
    rev: readRev(r0, cfg.rev, cfg),
    project: wsName ?? (cfg.rev ? firstStr(r0, [cfg.strOf(cfg.rev, "titleField")]) : undefined),
  };
}
export async function loadHome(ctx: UiComponentContext, cfg: HomeConfig) {
  const queryHrefs = await loadQueryHrefs(ctx.operations, ctx.invoke, ctx.signal);
  const [raw, ws, src, ev, stmts, sections] = await Promise.all([
    optRead(ctx, cfg.template, cfg),
    optRead(ctx, cfg.ws, cfg),
    optRead(ctx, cfg.rev, cfg),
    optRead(ctx, cfg.evn, cfg),
    readStmts(ctx, cfg),
    Promise.all(cfg.sections.map((s) => loadSection(ctx, s, cfg, queryHrefs))),
  ]);
  const [title, meta] = [titleOf(raw, cfg), projectMeta(ws, src, cfg)];
  return { title, ...meta, stmts, hasEvents: Array.isArray(ev?.items) && ev.items.length > 0, sections };
}
export type HomeData = Awaited<ReturnType<typeof loadHome>>;
export const combinedItems = (sec: SectionData): readonly { label: string; href: string; description?: string }[] => [
  ...sec.links,
  ...sec.cards.flatMap((c) => c.items),
];
export const bodySections = (ss: readonly SectionData[]) => (ss.length > 3 ? ss.slice(0, -1) : ss);
