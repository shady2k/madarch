import { useEffect, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import type { UiReactComponentProps } from "@madarch/contract-ui";
import { query, str, type Statement } from "./data.ts";
import { Panel, type Selection } from "./panel.tsx";
import { t } from "./messages.ts";

type Props = {
  page: string;
  sourceId?: string;
  revision?: number;
  fallback?: string;
  title?: string;
  sections?: Readonly<Record<string, string>>;
  topic?: { name: string; label: string };
  Link: ComponentType<{
    text: ReactNode;
    index: number;
    gap: boolean;
    proposed: boolean;
    stale: boolean;
    onOpen: (trigger: HTMLElement) => void;
  }>;
};

function useStatements(context: UiReactComponentProps["context"], p: Props) {
  const [groups, setGroups] = useState<{ page: Statement[] | null; dependents: Statement[] | null }>();
  const { page, sourceId, revision } = p;
  useEffect(() => {
    let active = true;
    void Promise.all([
      query(context, "statement.page", { page, includeRelations: false }),
      sourceId ? query(context, "statement.dependents", { sourceId, includeRelations: false }) : null,
    ]).then(([rows, dependents]) => {
      if (active) setGroups({ page: rows, dependents });
    });
    return () => {
      active = false;
    };
  }, [context.operations, context.invoke, context.signal, page, sourceId, revision]);
  return groups;
}

function listSections(rows: Statement[]) {
  const sections = new Map<string, Statement[]>();
  for (const row of rows) {
    const section = str(row.entity.section) ?? "";
    const list = sections.get(section);
    if (list) list.push(row);
    else sections.set(section, [row]);
  }
  let index = 0;
  return [...sections]
    .sort(([a], [b]) => Number(b === "overview") - Number(a === "overview"))
    .map(([section, items]) => [section, items.map((row) => ({ row, index: ++index }))] as const);
}

function statementText(topic: Props["topic"], section: string, row: Statement) {
  const text = section === "overview" ? <span className="text-lg lg:text-xl">{row.text}</span> : row.text;
  return topic && row.entity.name === topic.name ? (
    <>
      {topic.label}: {text}
    </>
  ) : (
    text
  );
}
function sectionTitle(sections: Props["sections"], section: string) {
  const title = sections && Object.hasOwn(sections, section) ? sections[section] : undefined;
  return title ? <h3 className="text-section">{title}</h3> : null;
}

function StatementGroups({
  rows,
  options,
  open,
}: {
  rows: Statement[];
  options: Props;
  open: (selection: Selection) => void;
}): ReactElement {
  return (
    <div className="statement-groups">
      {listSections(rows).map(([section, items]) => (
        <section key={section} className="statement-section" data-section={section}>
          {sectionTitle(options.sections, section)}
          <ul className="m-0 list-none p-0">
            {items.map(({ row, index }) => (
              <li key={row.id}>
                <options.Link
                  text={statementText(options.topic, section, row)}
                  index={index}
                  proposed={row.entity.acceptance === "proposed"}
                  stale={row.entity.freshness === "stale"}
                  gap={row.entity.availability === "missing" || row.entity.support === "unknown"}
                  onOpen={(trigger) => {
                    open({ row, trigger });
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

function PageStatements({
  rows,
  options,
  open,
}: {
  rows: Statement[] | null;
  options: Props;
  open: (value: Selection) => void;
}) {
  if (!rows?.length) return options.fallback ? <p className="text-muted">{options.fallback}</p> : null;
  return (
    <>
      {options.title ? <h2 className="text-section">{options.title}</h2> : null}
      <StatementGroups options={options} rows={rows} open={open} />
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
      {dependents.length > 0 ? (
        <section>
          <h2 className="text-section">{t("dependents")}</h2>
          <StatementGroups options={options} rows={dependents} open={setSelected} />
        </section>
      ) : null}
      <Panel context={context} selected={selected} close={setSelected.bind(null, null)} />
    </>
  );
}

export default function EvidencePanel({ context, props }: UiReactComponentProps<Props>): ReactElement | null {
  return props ? <Contents key={props.page} context={context} options={props} /> : null;
}
