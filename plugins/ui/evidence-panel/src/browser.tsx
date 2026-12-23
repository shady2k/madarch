import { useEffect, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";
import { query, str, type Statement } from "./data.ts";
import { Panel, type Selection } from "./panel.tsx";
import { t, type Bindings } from "./messages.ts";

type Mode = "lead" | "body";
type LinkProps = {
  text: ReactNode;
  index: number;
  gap: boolean;
  proposed: boolean;
  stale: boolean;
  onOpen: (e: HTMLElement) => void;
};
type Props = {
  page: string;
  sourceId?: string;
  revision?: number;
  fallback?: string;
  title?: string;
  sections?: Readonly<Record<string, string>>;
  topic?: { name: string; label: string };
  rows?: readonly Statement[] | null;
  sectionMode?: Mode;
  indexStart?: number;
  bindings?: Bindings;
  Link: ComponentType<LinkProps>;
};
const isLead = (s: string, lead?: string) => s === "" || (Boolean(lead) && s === lead);
const sectionOf = (row: Statement, field?: string) => (field ? str(row.entity[field]) : undefined) ?? "";
const keepMode = (s: string, mode?: Mode, lead?: string) =>
  mode === "lead" ? isLead(s, lead) : mode !== "body" || !isLead(s, lead);
const leadRank = (section: string, lead?: string) => Number(Boolean(lead) && section === lead);
function useStatements(ctx: UiReactComponentProps["context"], p: Props) {
  const [groups, setGroups] = useState<{ page: readonly Statement[] | null; dependents: Statement[] | null }>();
  const { page, sourceId, revision, rows, bindings } = p;
  useEffect(() => {
    if (rows !== undefined) return;
    let active = true;
    const ops = bindings?.operations;
    void Promise.all([
      query(ctx, ops?.page, { page, includeRelations: false }, bindings?.fields),
      sourceId ? query(ctx, ops?.dependents, { sourceId, includeRelations: false }, bindings?.fields) : null,
    ]).then(([res, d]) => {
      if (active) setGroups({ page: res, dependents: d });
    });
    return () => {
      active = false;
    };
  }, [ctx.operations, ctx.invoke, ctx.signal, page, sourceId, revision, rows, bindings]);
  return rows !== undefined ? { page: rows, dependents: null } : groups;
}
function listSections(rows: readonly Statement[], mode?: Mode, start = 0, bindings?: Bindings) {
  const sections = new Map<string, Statement[]>();
  const [field, lead] = [bindings?.fields?.section, bindings?.section];
  for (const row of rows) {
    const s = sectionOf(row, field);
    if (!keepMode(s, mode, lead)) continue;
    sections.set(s, [...(sections.get(s) ?? []), row]);
  }
  let index = start;
  return [...sections]
    .sort(([a], [b]) => leadRank(b, lead) - leadRank(a, lead))
    .map(([section, items]) => [section, items.map((row) => ({ row, index: ++index }))] as const);
}
const hasTopic = (row: Statement, topic: Props["topic"], bindings?: Bindings) => {
  const field = bindings?.fields?.name;
  return Boolean(topic && field && row.entity[field] === topic.name);
};
const stmtText = (topic: Props["topic"], section: string, row: Statement, bindings?: Bindings) => {
  const text = bindings?.section === section ? <span className="text-lg lg:text-xl">{row.text}</span> : row.text;
  return hasTopic(row, topic, bindings) ? (
    <>
      {topic?.label}: {text}
    </>
  ) : (
    text
  );
};
const HEAD_BODY = "m-0 text-[16px] font-semibold leading-[1.35] text-ink [font-family:var(--font-sans)]";
const HEAD_SECTION = "m-0 text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink [font-family:var(--font-sans)]";
const HEAD_SUB =
  "m-0 text-[length:var(--fs-h3)] font-semibold leading-[var(--fs-h3-line)] text-ink [font-family:var(--font-sans)]";
const sectionTitle = (sections: Props["sections"], section: string, mode?: Mode) => {
  const title = mode !== "lead" && sections && Object.hasOwn(sections, section) ? sections[section] : undefined;
  return title ? <h3 className={mode === "body" ? HEAD_BODY : HEAD_SUB}>{title}</h3> : null;
};
const GROUP_CLS = { lead: "home-lead [font-family:var(--font-serif)]", body: "flex flex-col gap-[28px]" } as const;
const rowFlags = (row: Statement, mode: Mode | undefined, bindings?: Bindings) => {
  const [f, m] = [bindings?.fields, bindings?.markers];
  const off = Boolean(mode) || !f || !m;
  if (off) return { proposed: false, stale: false, gap: false };
  const gap = row.entity[f.availability] === m.missing || row.entity[f.support] === m.unknown;
  return { proposed: row.entity[f.acceptance] === m.proposed, stale: row.entity[f.freshness] === m.stale, gap };
};
function StatementGroups(p: { rows: readonly Statement[]; options: Props; open: (s: Selection) => void }) {
  const mode = p.options.sectionMode;
  const cls = mode ? GROUP_CLS[mode] : "statement-groups";
  return (
    <div className={cls}>
      {listSections(p.rows, mode, p.options.indexStart, p.options.bindings).map(([section, items]) => (
        <section key={section} className="statement-section min-w-0" data-section={section}>
          {sectionTitle(p.options.sections, section, mode)}
          <ul className="m-0 list-none p-0">
            {items.map(({ row, index }) => (
              <li key={row.id}>
                <p.options.Link
                  text={stmtText(p.options.topic, section, row, p.options.bindings)}
                  index={index}
                  {...rowFlags(row, mode, p.options.bindings)}
                  onOpen={(trigger) => {
                    p.open({ row, trigger });
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
function PageStatements(p: { rows: readonly Statement[] | null; options: Props; open: (v: Selection) => void }) {
  if (!p.rows?.length) return p.options.fallback ? <p className="text-muted">{p.options.fallback}</p> : null;
  return (
    <>
      {p.options.title ? <h2 className={HEAD_SECTION}>{p.options.title}</h2> : null}
      <StatementGroups options={p.options} rows={p.rows} open={p.open} />
    </>
  );
}
function Contents({ context, options }: { context: UiReactComponentProps["context"]; options: Props }): ReactElement {
  const groups = useStatements(context, options);
  const [selected, setSelected] = useState<Selection | null>(null);
  const dependents = groups?.dependents ?? [];
  return (
    <>
      {groups ? <PageStatements rows={groups.page} options={options} open={setSelected} /> : null}
      {dependents.length > 0 && (
        <section>
          <h2 className={HEAD_SECTION}>{t("dependents")}</h2>
          <StatementGroups options={options} rows={dependents} open={setSelected} />
        </section>
      )}
      <Panel context={context} bindings={options.bindings} selected={selected} close={setSelected.bind(null, null)} />
    </>
  );
}
export default function EvidencePanel({ context, props }: UiReactComponentProps<Props>): ReactElement | null {
  return props ? <Contents key={props.page} context={context} options={props} /> : null;
}
