import { useEffect, useState, type ReactElement } from "react";
import { hashHref, record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import {
  Badge,
  InlineGroup,
  Metadata,
  PageHeader,
  PageTitle,
  Paragraph,
  SectionTitle,
  Stack,
  TextLink,
} from "@madarch/ui-primitives";
type Card = { readonly label: string; readonly operation: string; readonly total: number };
type Milestone = { readonly id: string; readonly name: string; readonly status?: string; readonly criterion?: string };
type HomeState = {
  readonly title: string;
  readonly description: string;
  readonly cards: readonly Card[];
  readonly milestone?: Milestone;
};
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const COUNT_ONLY = new Set(["file.list", "symbol.list", "directory.list"]);
const LINKED = new Set(["adr.list", "open-question.list", "rule.list", "task.list"]);
const CLS =
  "record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4 shadow-[var(--shadow-low)]";
function countOf(value: unknown): number {
  const rec = record(value);
  if (typeof rec?.total === "number") return rec.total;
  const items = rec ? rec.items : value;
  return Array.isArray(items) ? items.length : 0;
}
function toSection(item: unknown, vis: ReadonlySet<string> | null, names: ReadonlySet<string>) {
  const r = record(item);
  if (!r) return [];
  const [id, label, op] = [str(r.id), str(r.label), str(r.listOperation)];
  if (!id || !label || !op) return [];
  return names.has(op) && (!vis || vis.has(id)) ? [{ label, operation: op }] : [];
}
function resolveSections(ctx: UiComponentContext, raw: Record<string, unknown> | undefined) {
  const cols = ctx.operations.filter((op) => op.collection);
  const names = new Set(cols.map((op) => op.name));
  const visArr = raw ? record(record(raw.state)?.settings)?.visibleSections : undefined;
  const vis = Array.isArray(visArr) ? new Set(visArr.filter((s): s is string => typeof s === "string")) : null;
  const mapped = (Array.isArray(raw?.sections) ? raw.sections : []).flatMap((item) => toSection(item, vis, names));
  return mapped.length ? mapped : cols.map((op) => ({ label: op.collection?.label ?? op.name, operation: op.name }));
}
function pickMilestone(raw: unknown): Milestone | undefined {
  const rec = record(raw);
  const items = rec ? rec.items : raw;
  const first = Array.isArray(items) ? record(items[0]) : undefined;
  if (!first) return undefined;
  const [id, name] = [str(first.id), str(first.name) ?? str(first.title)];
  if (!id || !name) return undefined;
  const opt = (k: "status" | "criterion") => (str(first[k]) ? { [k]: str(first[k]) } : {});
  return { id, name, ...opt("status"), ...opt("criterion") };
}
function metaField(raw: Record<string, unknown> | undefined, key: string, fb: string): string {
  const [st, pr] = [raw ? record(raw.state) : undefined, raw ? record(raw.preset) : undefined];
  return (st ? str(st[key]) : undefined) ?? (pr ? str(pr[key]) : undefined) ?? fb;
}
async function loadHome(ctx: UiComponentContext): Promise<HomeState> {
  const hasState = ctx.operations.some((op) => op.name === "template.state");
  const raw = hasState ? record(await ctx.invoke("template.state", {}, ctx.signal).catch(() => undefined)) : undefined;
  let milestone: Milestone | undefined;
  const cards = await Promise.all(
    resolveSections(ctx, raw).map(async ({ label, operation }) => {
      const res = await ctx.invoke(operation, COUNT_ONLY.has(operation) ? { limit: 1 } : {}, ctx.signal).catch(() => 0);
      if (operation === "milestone.list") {
        const active = await ctx
          .invoke(operation, { where: { status: "active" }, limit: 1 }, ctx.signal)
          .catch(() => 0);
        milestone = pickMilestone(active) ?? pickMilestone(res);
      }
      return { label, operation, total: countOf(res) };
    }),
  );
  return {
    title: metaField(raw, "title", "Рабочее пространство"),
    description: metaField(raw, "description", ""),
    cards,
    ...(milestone ? { milestone } : {}),
  };
}
function MilestoneCard({
  milestone,
  cards,
}: {
  readonly milestone: Milestone;
  readonly cards: readonly Card[];
}): ReactElement {
  return (
    <section className={CLS}>
      <Stack gap={2}>
        <InlineGroup gap={2} className="items-center">
          <SectionTitle>
            <TextLink
              href={hashHref("collection", "milestone.list", milestone.id)}
              className="no-underline hover:underline"
            >{`Веха: ${milestone.name}`}</TextLink>
          </SectionTitle>
          {milestone.status ? <Badge>{milestone.status}</Badge> : null}
        </InlineGroup>
        {milestone.criterion ? <Paragraph className="text-small text-ink">{milestone.criterion}</Paragraph> : null}
        <InlineGroup gap={2}>
          {cards
            .filter((c) => LINKED.has(c.operation))
            .map((c) => (
              <TextLink key={c.operation} href={hashHref("collection", c.operation)} className="no-underline">
                <Badge>{`${c.label}: ${String(c.total)}`}</Badge>
              </TextLink>
            ))}
        </InlineGroup>
      </Stack>
    </section>
  );
}
export default function HomeView({ context }: UiReactComponentProps): ReactElement {
  const [data, setData] = useState<HomeState | null>(null);
  useEffect(() => {
    let active = true;
    void loadHome(context).then((next) => {
      if (active) setData(next);
    });
    return () => {
      active = false;
    };
  }, [context]);
  if (!data) return <Paragraph className="text-small text-muted">Загрузка…</Paragraph>;
  return (
    <Stack gap={4} className="ui-home-view">
      <PageHeader>
        <PageTitle>{data.title}</PageTitle>
        {data.description ? <Paragraph className="text-small text-muted">{data.description}</Paragraph> : null}
      </PageHeader>
      {data.milestone ? <MilestoneCard milestone={data.milestone} cards={data.cards} /> : null}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
        {data.cards.map((c) => (
          <section key={c.operation} className={CLS}>
            <Stack gap={1}>
              <SectionTitle>
                <TextLink href={hashHref("collection", c.operation)} className="no-underline hover:underline">
                  {c.label}
                </TextLink>
              </SectionTitle>
              <Metadata>{`Записей: ${String(c.total)}`}</Metadata>
            </Stack>
          </section>
        ))}
      </div>
    </Stack>
  );
}
