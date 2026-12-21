import { translateDefault } from "@madarch/contract-i18n";
import { hashHref, record, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";

export type Row = Readonly<Record<string, unknown>>;
export type Stmt = { id: string; text: string; entity: Row; outgoing: readonly unknown[] };
export type Item = { label: string; description?: string; date: string; href: string };
export type CardData = { name: string; title: string; items: Item[]; emptyMessage: string };
export const has = (ctx: UiComponentContext, name: string) => ctx.operations.some((op) => op.name === name);
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const read = async (ctx: UiComponentContext, name: string, input: object) =>
  has(ctx, name) ? record(await ctx.invoke(name, input, ctx.signal).catch(() => null)) : undefined;

const firstStr = (row: Row | undefined, keys: readonly string[]) =>
  keys.map((k) => str(row?.[k])).find((v): v is string => v !== undefined);

function entry(name: string, raw: unknown): Item[] {
  const row = record(raw);
  const label = firstStr(row, ["title", "name", "path"]);
  if (!row || typeof row.id !== "string" || !label) return [];
  const d = firstStr(row, ["summary", "description", "purpose", "goal", "context"]);
  const date = str(row.updatedAt) ?? "";
  return [{ label, date, href: hashHref("collection", name, row.id), ...(d && d !== label ? { description: d } : {}) }];
}

async function list(ctx: UiComponentContext, name: string, input: object = {}) {
  const page = await read(ctx, name, { limit: 5, ...input });
  return Array.isArray(page?.items) ? (page.items as unknown[]).flatMap((r) => entry(name, r)) : undefined;
}

async function card(ctx: UiComponentContext, name: string, title: string, input?: object): Promise<CardData> {
  const items = await list(ctx, name, input);
  return { name, title, items: items ?? [], emptyMessage: items ? t("empty-section") : t("unavailable-section") };
}

async function archCard(ctx: UiComponentContext): Promise<CardData | undefined> {
  const ops = ["component.list", "diagram.list", "service.list"].filter((op) => has(ctx, op));
  const cards = await Promise.all(ops.map((op) => card(ctx, op, t("architecture"))));
  return cards.find((c) => c.items.length > 0) ?? cards[0];
}

async function readStmts(ctx: UiComponentContext) {
  const items = (await read(ctx, "statement.page", { page: "home", includeRelations: false }))?.items;
  const all = (Array.isArray(items) ? (items as unknown[]) : []).flatMap((x): Stmt[] => {
    const [r, e] = [record(x), record(record(x)?.entity)];
    if (!e || typeof e.id !== "string" || typeof e.text !== "string") return [];
    return [{ id: e.id, text: e.text, entity: e, outgoing: Array.isArray(r?.outgoing) ? r.outgoing : [] }];
  });
  const isLead = (s: Stmt) => !str(s.entity.section) || s.entity.section === "overview";
  return { lead: all.filter(isLead), body: all.filter((s) => !isLead(s)) };
}

function titleOf(raw: Row | undefined) {
  const preset = record(raw?.preset);
  const title = record(raw?.state)?.title ?? preset?.title;
  return translateDefault(preset?.presentation, "title", typeof title === "string" ? title : t("project-map"));
}

async function milestoneList(ctx: UiComponentContext) {
  const active = await list(ctx, "milestone.list", { where: { status: "active" }, limit: 1 });
  return (active && !active.length ? await list(ctx, "milestone.list", { limit: 1 }) : active) ?? [];
}

function projectMeta(ws: Row | undefined, src: Row | undefined) {
  const first = Array.isArray(src?.items) ? (src.items as unknown[])[0] : undefined;
  const r0 = record(first);
  const rev = firstStr(r0, ["tree_snapshot"])?.slice(0, 7) ?? firstStr(r0, ["default_branch"]);
  const project = firstStr(record(ws?.workspace), ["name"]) ?? firstStr(r0, ["name"]);
  return { rev, project };
}

export async function loadHome(ctx: UiComponentContext) {
  const [raw, ws, src, ev, stmts, milestone, arch, domains, decisions, questions] = await Promise.all([
    read(ctx, "template.state", {}),
    read(ctx, "workspace.current", {}),
    read(ctx, "repository.list", { limit: 1 }),
    read(ctx, "events.list", { limit: 1 }),
    readStmts(ctx),
    milestoneList(ctx),
    archCard(ctx),
    card(ctx, "use-case.list", t("domains")),
    card(ctx, "adr.list", t("decisions")),
    card(ctx, "open-question.list", t("questions"), { where: { status: "open" } }),
  ]);
  const hasEvents = Array.isArray(ev?.items) && ev.items.length > 0;
  return {
    title: titleOf(raw),
    ...projectMeta(ws, src),
    stmts,
    milestone,
    arch,
    domains,
    decisions,
    questions,
    hasEvents,
  };
}

export type HomeData = Awaited<ReturnType<typeof loadHome>>;

export function workItems(ctx: UiComponentContext, data: HomeData) {
  const base = hashHref("collection", "task.list");
  const links = has(ctx, "task.list")
    ? [
        { label: t("tasks"), href: base },
        { label: t("board"), href: `${base}?view=board` },
      ]
    : [];
  return [...links, ...data.milestone];
}
