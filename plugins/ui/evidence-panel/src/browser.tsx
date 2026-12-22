import { useEffect, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";
import { query, str, type Statement } from "./data.ts";
import { Panel, type Selection } from "./panel.tsx";
import { t } from "./messages.ts";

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
  Link: ComponentType<LinkProps>;
};
const isLead = (s: string) => s === "" || s === "overview";
function useStatements(ctx: UiReactComponentProps["context"], p: Props) {
  const [groups, setGroups] = useState<{ page: readonly Statement[] | null; dependents: Statement[] | null }>();
  const { page, sourceId, revision, rows } = p;
  useEffect(() => {
    if (rows !== undefined) return;
    let active = true;
    void Promise.all([
      query(ctx, "statement.page", { page, includeRelations: false }),
      sourceId ? query(ctx, "statement.dependents", { sourceId, includeRelations: false }) : null,
    ]).then(([res, d]) => {
      if (active) setGroups({ page: res, dependents: d });
    });
    return () => {
      active = false;
    };
  }, [ctx.operations, ctx.invoke, ctx.signal, page, sourceId, revision, rows]);
  return rows !== undefined ? { page: rows, dependents: null } : groups;
}
function listSections(rows: readonly Statement[], mode?: Mode, start = 0) {
  const sections = new Map<string, Statement[]>();
  for (const row of rows) {
    const s = str(row.entity.section) ?? "";
    if (mode === "lead" ? !isLead(s) : mode === "body" && isLead(s)) continue;
    const list = sections.get(s);
    if (list) list.push(row);
    else sections.set(s, [row]);
  }
  let index = start;
  return [...sections]
    .sort(([a], [b]) => Number(b === "overview") - Number(a === "overview"))
    .map(([section, items]) => [section, items.map((row) => ({ row, index: ++index }))] as const);
}
const stmtText = (topic: Props["topic"], section: string, row: Statement) => {
  const text = section === "overview" ? <span className="text-lg lg:text-xl">{row.text}</span> : row.text;
  return topic && row.entity.name === topic.name ? (
    <>
      {topic.label}: {text}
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
function StatementGroups(p: { rows: readonly Statement[]; options: Props; open: (s: Selection) => void }) {
  const mode = p.options.sectionMode;
  const cls = mode ? GROUP_CLS[mode] : "statement-groups";
  return (
    <div className={cls}>
      {listSections(p.rows, mode, p.options.indexStart).map(([section, items]) => (
        <section key={section} className="statement-section min-w-0" data-section={section}>
          {sectionTitle(p.options.sections, section, mode)}
          <ul className="m-0 list-none p-0">
            {items.map(({ row, index }) => (
              <li key={row.id}>
                <p.options.Link
                  text={stmtText(p.options.topic, section, row)}
                  index={index}
                  proposed={!mode && row.entity.acceptance === "proposed"}
                  stale={!mode && row.entity.freshness === "stale"}
                  gap={!mode && (row.entity.availability === "missing" || row.entity.support === "unknown")}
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
      <Panel context={context} selected={selected} close={setSelected.bind(null, null)} />
    </>
  );
}
export default function EvidencePanel({ context, props }: UiReactComponentProps<Props>): ReactElement | null {
  return props ? <Contents key={props.page} context={context} options={props} /> : null;
}
