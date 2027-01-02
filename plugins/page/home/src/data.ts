import { isJsonValue } from "@madarch/contract-object";
import { translateDefault } from "@madarch/contract-i18n";
import {
  hashHref,
  jsonObject,
  loadQueryHrefs,
  objectHrefForOperation,
  record,
  type UiComponentContext,
  type JsonObject,
  type JsonValue,
} from "@madarch/contract-ui";
import { num, str, strOf, type HomeConfig, type HomeSectionConfig, type ListItem } from "./config.ts";
import { label as tKey, t } from "./messages.ts";

const isArray = (value: JsonValue | undefined): value is readonly JsonValue[] => Array.isArray(value);
const decodeRow = (raw: object | undefined): JsonObject | undefined => (isJsonValue(raw) ? jsonObject(raw) : undefined);

type Stmt = { id: string; text: string; entity: JsonObject; outgoing: readonly JsonValue[] };
type Item = { label: string; description?: string; date: string; href: string };
export const has = (ctx: UiComponentContext, name: string) => ctx.operations.some((op) => op.name === name);
async function readRaw(ctx: UiComponentContext, name: string, input: object) {
  const op = ctx.operations.find((entry) => entry.name === name);
  if (!op) return undefined;
  if (!op.entityType || !op.collection) return record(await ctx.invoke(name, input, ctx.signal).catch(() => null));
  const { where, search, ...params } = record(input) ?? {};
  const query = { offset: 0, ...params, type: op.entityType, fields: where, query: search };
  return record(await ctx.invoke("graph.search", query, ctx.signal).catch(() => null));
}
async function read(ctx: UiComponentContext, name: string, input: object) {
  return decodeRow(await readRaw(ctx, name, input));
}
const optRead = (ctx: UiComponentContext, r: JsonObject | undefined, counts?: JsonObject) =>
  r && counts?.[strOf(r, "operation")] !== 0
    ? read(ctx, strOf(r, "operation"), record(r.input) ?? {})
    : Promise.resolve(undefined);
const firstStr = (row: JsonObject | undefined, keys: readonly string[]) =>
  keys.map((k) => str(row?.[k])).find((v): v is string => v !== undefined);
const optDesc = (d: string | undefined, label: string) => (d && d !== label ? { description: d } : {});
const dateOf = (row: JsonObject, field?: string) => (field ? (str(row[field]) ?? "") : "");
function entry(ctx: UiComponentContext, name: string, raw: JsonValue, cfg: HomeConfig): Item[] {
  const row = jsonObject(raw);
  const label = firstStr(row, cfg.titleFields);
  const href = row && typeof row.id === "string" ? objectHrefForOperation(ctx.operations, name, row.id) : undefined;
  if (!row || !label || !href) return [];
  return [{ label, date: dateOf(row, cfg.dateField), href, ...optDesc(firstStr(row, cfg.summaryFields), label) }];
}
async function list(ctx: UiComponentContext, name: string, cfg: HomeConfig, input: object = {}) {
  const page = await read(ctx, name, input);
  return isArray(page?.items) ? page.items.flatMap((r) => entry(ctx, name, r, cfg)) : undefined;
}
async function loadCard(ctx: UiComponentContext, item: ListItem, cfg: HomeConfig, title: string, href: string) {
  const p = await list(ctx, item.operation, cfg, item.input);
  const items = p && !p.length && item.fallbackInput ? await list(ctx, item.operation, cfg, item.fallbackInput) : p;
  return {
    name: item.operation,
    title,
    href,
    items: items ?? [],
    unavailable: items === undefined,
  };
}
async function loadSection(
  ctx: UiComponentContext,
  sec: HomeSectionConfig,
  cfg: HomeConfig,
  hrefs: ReadonlyMap<string, string>,
  counts: JsonObject | undefined,
) {
  const hrefOf = (op: string) => hrefs.get(op) ?? hashHref("catalog");
  const hasLinks = sec.items.some((i) => i.kind === "link");
  const visible = (op: string) => has(ctx, op) && counts?.[op] !== 0;
  const links = sec.items.flatMap((i) => {
    if (i.kind !== "link" || !visible(i.operation)) return [];
    const qs = new URLSearchParams(i.query).toString();
    return [{ label: tKey(i.labelKey), href: qs ? `${hrefOf(i.operation)}?${qs}` : hrefOf(i.operation) }];
  });
  const listItems = sec.items.filter((i): i is ListItem => i.kind === "list" && has(ctx, i.operation));
  const fallback = tKey(sec.labelKey);
  const titleFor = (op: string) =>
    (!hasLinks && listItems.length > 1 ? ctx.operations.find((o) => o.name === op)?.collection?.label : undefined) ??
    fallback;
  const cards = await Promise.all(
    listItems
      .filter((i) => visible(i.operation))
      .map((i) => loadCard(ctx, i, cfg, titleFor(i.operation), hrefOf(i.operation))),
  );
  return {
    key: sec.key,
    labelKey: sec.labelKey,
    hasLinks,
    links,
    cards: cards.filter((c) => c.items.length || c.unavailable),
  };
}
function parseStmt(raw: JsonValue, field: string): Stmt[] {
  const r = jsonObject(raw);
  const e = jsonObject(r?.entity);
  return e && typeof e.id === "string" && typeof e[field] === "string"
    ? [{ id: e.id, text: e[field], entity: e, outgoing: isArray(r?.outgoing) ? r.outgoing : [] }]
    : [];
}
async function readStmts(ctx: UiComponentContext, cfg: HomeConfig) {
  if (!cfg.ev) return { lead: [], body: [] };
  const items = (await optRead(ctx, cfg.ev))?.items;
  const [field, secField, sec] = [strOf(cfg.ev, "textField"), strOf(cfg.ev, "sectionField"), strOf(cfg.ev, "section")];
  const all = isArray(items) ? items.flatMap((x) => parseStmt(x, field)) : [];
  const isLead = (s: Stmt) => !str(s.entity[secField]) || s.entity[secField] === sec;
  return { lead: all.filter(isLead), body: all.filter((s) => !isLead(s)) };
}
function titleOf(raw: JsonObject = {}, cfg: HomeConfig) {
  const key = cfg.template ? strOf(cfg.template, "titleField") : "";
  if (!key) return t("project-map");
  const [preset, state] = [jsonObject(raw.preset) ?? {}, jsonObject(raw.state) ?? {}];
  return translateDefault(jsonObject(preset.presentation), key, str(state[key] ?? preset[key]) ?? t("project-map"));
}
const revOf = (r0: JsonObject | undefined, rev: JsonObject | undefined) =>
  rev
    ? (firstStr(r0, [strOf(rev, "snapshotField")])?.slice(0, num(rev.snapshotLength, 7)) ??
      firstStr(r0, [strOf(rev, "branchField")]))
    : undefined;
function projectMeta(ws: JsonObject | undefined, src: JsonObject | undefined, cfg: HomeConfig) {
  const r0 = jsonObject(isArray(src?.items) ? src.items[0] : undefined);
  const wsName = cfg.ws
    ? firstStr(jsonObject(ws?.[strOf(cfg.ws, "select")]), [strOf(cfg.ws, "titleField")])
    : undefined;
  return {
    rev: revOf(r0, cfg.rev),
    project: wsName ?? (cfg.rev ? firstStr(r0, [strOf(cfg.rev, "titleField")]) : undefined),
  };
}
function readCountBatches(ctx: UiComponentContext, names: readonly string[]) {
  const batches = [];
  for (let i = 0; i < Math.max(1, names.length); i += 256) {
    batches.push(read(ctx, "graph.counts", { collections: names.slice(i, i + 256) }));
  }
  return Promise.all(batches);
}

async function readCounts(ctx: UiComponentContext, live?: JsonObject) {
  // View metadata is provisioned automatically and is not a workspace record.
  const viewKinds = new Set(
    ctx.operations
      .filter((op) => op.objectRole && op.objectRole !== "sources" && op.entityKind)
      .map((op) => op.entityKind),
  );
  const collections = ctx.operations.filter((op) => op.collection !== undefined);
  const results = live
    ? []
    : await readCountBatches(
        ctx,
        collections.map((op) => op.name),
      );
  const counts: JsonObject = live ?? Object.fromEntries(results.flatMap((result) => Object.entries(result ?? {})));
  const absentGraph = !has(ctx, "graph.counts") && collections.length === 0;
  const countedEmpty =
    results.every((result) => result !== undefined) &&
    collections.filter((op) => !op.entityKind || !viewKinds.has(op.entityKind)).every((op) => counts[op.name] === 0);
  return { counts, empty: absentGraph || countedEmpty };
}

export async function loadHome(ctx: UiComponentContext, cfg: HomeConfig, live?: object) {
  const metadata = Promise.all([cfg.template, cfg.ws, cfg.evn].map((r) => optRead(ctx, r)));
  const statements = readStmts(ctx, cfg);
  const { counts, empty } = await readCounts(ctx, decodeRow(live));
  const hrefs = empty
    ? new Map<string, string>()
    : await loadQueryHrefs(
        ctx.operations.filter((op) => !op.collection || counts[op.name] !== 0),
        ctx.invoke,
        ctx.signal,
      );
  const [[raw, ws, ev], stmts, src, sections] = await Promise.all([
    metadata,
    statements,
    optRead(ctx, cfg.rev, counts),
    empty ? [] : Promise.all(cfg.sections.map((s) => loadSection(ctx, s, cfg, hrefs, counts))),
  ]);
  return {
    title: titleOf(raw, cfg),
    ...projectMeta(ws, src, cfg),
    stmts,
    hasEvents: Boolean(Array.isArray(ev?.items) && ev.items.length),
    sections,
    empty,
  };
}
export type HomeData = Awaited<ReturnType<typeof loadHome>>;
export type SectionData = HomeData["sections"][number];
export const combinedItems = (s: SectionData) => [...s.links, ...s.cards.flatMap((c) => c.items)];
export const bodySections = (ss: readonly SectionData[]) => (ss.length > 3 ? ss.slice(0, -1) : ss);
