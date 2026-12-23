import { translateDefault } from "@madarch/contract-i18n";
import {
  hashHref,
  loadQueryHrefs,
  objectHrefForOperation,
  record,
  type UiComponentContext,
} from "@madarch/contract-ui";
import { num, str, strOf, type HomeConfig, type HomeSectionConfig, type ListItem, type Row } from "./config.ts";
import { label as tKey, t } from "./messages.ts";

type Stmt = { id: string; text: string; entity: Row; outgoing: readonly unknown[] };
type Item = { label: string; description?: string; date: string; href: string };
export const has = (ctx: UiComponentContext, name: string) => ctx.operations.some((op) => op.name === name);
const read = async (ctx: UiComponentContext, name: string, input: object) =>
  has(ctx, name) ? record(await ctx.invoke(name, input, ctx.signal).catch(() => null)) : undefined;
const optRead = (ctx: UiComponentContext, r: Row | undefined) =>
  r ? read(ctx, strOf(r, "operation"), record(r.input) ?? {}) : Promise.resolve(undefined);
const firstStr = (row: Row | undefined, keys: readonly string[]) =>
  keys.map((k) => str(row?.[k])).find((v): v is string => v !== undefined);
const optDesc = (d: string | undefined, label: string) => (d && d !== label ? { description: d } : {});
const dateOf = (row: Row, field?: string) => (field ? (str(row[field]) ?? "") : "");
function entry(ctx: UiComponentContext, name: string, raw: unknown, cfg: HomeConfig): Item[] {
  const row = record(raw);
  const label = firstStr(row, cfg.titleFields);
  const href = row && typeof row.id === "string" ? objectHrefForOperation(ctx.operations, name, row.id) : undefined;
  if (!row || !label || !href) return [];
  return [{ label, date: dateOf(row, cfg.dateField), href, ...optDesc(firstStr(row, cfg.summaryFields), label) }];
}
async function list(ctx: UiComponentContext, name: string, cfg: HomeConfig, input: object = {}) {
  const page = await read(ctx, name, input);
  return Array.isArray(page?.items) ? (page.items as unknown[]).flatMap((r) => entry(ctx, name, r, cfg)) : undefined;
}
async function loadCard(ctx: UiComponentContext, item: ListItem, cfg: HomeConfig, title: string, href: string) {
  const p = await list(ctx, item.operation, cfg, item.input);
  const items = p && !p.length && item.fallbackInput ? await list(ctx, item.operation, cfg, item.fallbackInput) : p;
  return {
    name: item.operation,
    title,
    href,
    items: items ?? [],
    emptyMessage: items ? t("empty-section") : t("unavailable-section"),
  };
}
async function loadSection(
  ctx: UiComponentContext,
  sec: HomeSectionConfig,
  cfg: HomeConfig,
  hrefs: ReadonlyMap<string, string>,
) {
  const hrefOf = (op: string) => hrefs.get(op) ?? hashHref("catalog");
  const hasLinks = sec.items.some((i) => i.kind === "link");
  const links = sec.items.flatMap((i) => {
    if (i.kind !== "link" || !has(ctx, i.operation)) return [];
    const qs = new URLSearchParams(i.query).toString();
    return [{ label: tKey(i.labelKey), href: qs ? `${hrefOf(i.operation)}?${qs}` : hrefOf(i.operation) }];
  });
  const listItems = sec.items.filter((i): i is ListItem => i.kind === "list" && has(ctx, i.operation));
  const fallback = tKey(sec.labelKey);
  const titleFor = (op: string) =>
    (!hasLinks && listItems.length > 1 ? ctx.operations.find((o) => o.name === op)?.collection?.label : undefined) ??
    fallback;
  const cards = await Promise.all(
    listItems.map((i) => loadCard(ctx, i, cfg, titleFor(i.operation), hrefOf(i.operation))),
  );
  return { key: sec.key, labelKey: sec.labelKey, hasLinks, links, cards };
}
function parseStmt(raw: unknown, field: string): Stmt[] {
  const [r, e] = [record(raw), record(record(raw)?.entity)];
  return e && typeof e.id === "string" && typeof e[field] === "string"
    ? [{ id: e.id, text: e[field], entity: e, outgoing: Array.isArray(r?.outgoing) ? r.outgoing : [] }]
    : [];
}
async function readStmts(ctx: UiComponentContext, cfg: HomeConfig) {
  if (!cfg.ev) return { lead: [], body: [] };
  const items = (await optRead(ctx, cfg.ev))?.items;
  const [field, secField, sec] = [strOf(cfg.ev, "textField"), strOf(cfg.ev, "sectionField"), strOf(cfg.ev, "section")];
  const all = Array.isArray(items) ? items.flatMap((x) => parseStmt(x, field)) : [];
  const isLead = (s: Stmt) => !str(s.entity[secField]) || s.entity[secField] === sec;
  return { lead: all.filter(isLead), body: all.filter((s) => !isLead(s)) };
}
function titleOf(raw: Row = {}, cfg: HomeConfig) {
  const key = cfg.template ? strOf(cfg.template, "titleField") : "";
  if (!key) return t("project-map");
  const [preset, state] = [record(raw.preset) ?? {}, record(raw.state) ?? {}];
  return translateDefault(preset.presentation, key, str(state[key] ?? preset[key]) ?? t("project-map"));
}
const revOf = (r0: Row | undefined, rev: Row | undefined) =>
  rev
    ? (firstStr(r0, [strOf(rev, "snapshotField")])?.slice(0, num(rev.snapshotLength, 7)) ??
      firstStr(r0, [strOf(rev, "branchField")]))
    : undefined;
function projectMeta(ws: Row | undefined, src: Row | undefined, cfg: HomeConfig) {
  const r0 = record(Array.isArray(src?.items) ? (src.items as unknown[])[0] : undefined);
  const wsName = cfg.ws ? firstStr(record(ws?.[strOf(cfg.ws, "select")]), [strOf(cfg.ws, "titleField")]) : undefined;
  return {
    rev: revOf(r0, cfg.rev),
    project: wsName ?? (cfg.rev ? firstStr(r0, [strOf(cfg.rev, "titleField")]) : undefined),
  };
}
export async function loadHome(ctx: UiComponentContext, cfg: HomeConfig) {
  const hrefs = await loadQueryHrefs(ctx.operations, ctx.invoke, ctx.signal);
  const [[raw, ws, src, ev], stmts, sections] = await Promise.all([
    Promise.all([cfg.template, cfg.ws, cfg.rev, cfg.evn].map((r) => optRead(ctx, r))),
    readStmts(ctx, cfg),
    Promise.all(cfg.sections.map((s) => loadSection(ctx, s, cfg, hrefs))),
  ]);
  return {
    title: titleOf(raw, cfg),
    ...projectMeta(ws, src, cfg),
    stmts,
    hasEvents: Boolean(Array.isArray(ev?.items) && ev.items.length),
    sections,
  };
}
export type HomeData = Awaited<ReturnType<typeof loadHome>>;
export type SectionData = HomeData["sections"][number];
export const combinedItems = (s: SectionData) => [...s.links, ...s.cards.flatMap((c) => c.items)];
export const bodySections = (ss: readonly SectionData[]) => (ss.length > 3 ? ss.slice(0, -1) : ss);
