import { useEffect, useRef, useState, type ReactElement } from "react";
import { hashHref, record, type UiComponentContext, type UiReactComponentProps } from "@madarch/contract-ui";
import { Metadata, PageHeader, PageTitle, Paragraph, SectionTitle, Stack, TextLink } from "@madarch/ui-primitives";

interface SectionCard {
  readonly label: string;
  readonly operation: string;
  readonly total: number;
}
interface HomeState {
  readonly title: string;
  readonly description: string;
  readonly cards: readonly SectionCard[];
}

const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function countOf(value: unknown): number {
  const rec = record(value);
  if (typeof rec?.total === "number") return rec.total;
  const items = rec?.items ?? value;
  return Array.isArray(items) ? items.length : 0;
}

function parseVisible(raw: Record<string, unknown> | undefined): ReadonlySet<string> | null {
  const visible = record(record(raw?.state)?.settings)?.visibleSections;
  return Array.isArray(visible) ? new Set(visible.filter((s): s is string => typeof s === "string")) : null;
}

function parseSectionItem(item: unknown, vis: ReadonlySet<string> | null, colNames: ReadonlySet<string>) {
  const rec = record(item);
  if (!rec) return [];
  const [id, label, op] = [str(rec.id), str(rec.label), str(rec.listOperation)];
  if (!(id && label && op)) return [];
  if (vis && !vis.has(id)) return [];
  return colNames.has(op) ? [{ label, operation: op }] : [];
}

function resolveSections(ctx: UiComponentContext, raw: Record<string, unknown> | undefined) {
  const cols = ctx.operations.filter((op) => op.collection);
  const colNames = new Set(cols.map((op) => op.name));
  const vis = parseVisible(raw);
  const list = Array.isArray(raw?.sections) ? raw.sections : [];
  const mapped = list.flatMap((item) => parseSectionItem(item, vis, colNames));
  return mapped.length ? mapped : cols.map((op) => ({ label: op.collection?.label ?? op.name, operation: op.name }));
}

function pickMetaText(
  state: Record<string, unknown> | undefined,
  preset: Record<string, unknown> | undefined,
  key: string,
  fb: string,
): string {
  return str(state?.[key]) ?? str(preset?.[key]) ?? fb;
}

function readHomeMeta(raw: Record<string, unknown> | undefined) {
  const state = record(raw?.state);
  const preset = record(raw?.preset);
  return {
    title: pickMetaText(state, preset, "title", "Рабочее пространство"),
    description: pickMetaText(state, preset, "description", ""),
  };
}

async function loadHome(ctx: UiComponentContext): Promise<HomeState> {
  const hasState = ctx.operations.some((op) => op.name === "template.state");
  const raw = hasState ? record(await ctx.invoke("template.state", {}, ctx.signal).catch(() => undefined)) : undefined;
  const { title, description } = readHomeMeta(raw);
  const cards = await Promise.all(
    resolveSections(ctx, raw).map(async ({ label, operation }) => ({
      label,
      operation,
      total: countOf(await ctx.invoke(operation, {}, ctx.signal).catch(() => 0)),
    })),
  );
  return { title, description, cards };
}

function MarkdownBlock({
  text,
  renderBlock,
}: {
  text: string;
  renderBlock: UiComponentContext["renderBlock"];
}): ReactElement {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.replaceChildren(renderBlock("markdown", text));
  }, [text, renderBlock]);
  return <div ref={ref} />;
}

function SectionGrid({ cards }: { readonly cards: readonly SectionCard[] }): ReactElement {
  if (!cards.length) return <Paragraph className="text-small text-muted">Разделы не подключены.</Paragraph>;
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
      {cards.map((card) => (
        <section
          key={card.operation}
          className="record-section rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-4 shadow-[var(--shadow-low)]"
        >
          <Stack gap={1}>
            <SectionTitle>
              <TextLink href={hashHref("collection", card.operation)} className="no-underline hover:underline">
                {card.label}
              </TextLink>
            </SectionTitle>
            <Metadata>{`Записей: ${String(card.total)}`}</Metadata>
          </Stack>
        </section>
      ))}
    </div>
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
        {data.description ? <MarkdownBlock text={data.description} renderBlock={context.renderBlock} /> : null}
      </PageHeader>
      <SectionGrid cards={data.cards} />
    </Stack>
  );
}
