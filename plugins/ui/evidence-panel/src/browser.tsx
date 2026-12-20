import { useEffect, useRef, useState, type ComponentType, type ReactElement } from "react";
import type { UiButtonProps, UiReactComponentProps, UiSheetProps } from "@madarch/contract-ui";
import { query, str, type Source, type Statement } from "./data.ts";
import { SourceDetails, StatementDetails } from "./details.tsx";
import { t } from "./messages.ts";

type Props = {
  page: string;
  sourceId?: string;
  revision?: number;
  fallback?: string;
  title?: string;
  sections?: Readonly<Record<string, string>>;
  Link: ComponentType<{ text: string; index: number; gap: boolean; onOpen: (trigger: HTMLElement) => void }>;
};
type Selection = { row: Statement; trigger: HTMLElement };
type OpenSource = Extract<Source, { restricted: false }>;

function useStatements(context: UiReactComponentProps["context"], p: Props) {
  const [groups, setGroups] = useState<{ page: Statement[] | null; dependents: Statement[] | null }>();
  const { page, sourceId, revision } = p;
  useEffect(() => {
    let active = true;
    void Promise.all([
      query(context, "statement.page", { page }),
      sourceId ? query(context, "statement.dependents", { sourceId }) : null,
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
  const sections = new Map<string, { row: Statement; index: number }[]>();
  rows.forEach((row, offset) => {
    const section = str(row.entity.section) ?? "";
    const list = sections.get(section) ?? [];
    list.push({ row, index: offset + 1 });
    sections.set(section, list);
  });
  return [...sections];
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
          {section ? <h3 className="text-section">{options.sections?.[section] ?? section}</h3> : null}
          <ul className="m-0 list-none p-0">
            {items.map(({ row, index }) => (
              <li key={row.id}>
                <options.Link
                  text={row.text}
                  index={index}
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

type PanelProps = { context: UiReactComponentProps["context"]; selected: Selection | null; close: () => void };
function Panel({ context, selected, close }: PanelProps): ReactElement {
  const [source, setSource] = useState<OpenSource>();
  const Sheet = context.component<UiSheetProps>("ui.sheet");
  const trigger = useRef<HTMLElement | null>(null);
  if (selected) trigger.current = selected.trigger;
  const back = () => {
    setSource(undefined);
  };
  const changeOpen = (open: boolean) => {
    if (open) return;
    back();
    close();
  };
  return (
    <Sheet
      open={Boolean(selected)}
      side="right"
      title={t("title")}
      className="evidence-panel"
      closeLabel={t("return-to-text")}
      showCloseLabel
      onCloseAutoFocus={(event) => {
        event.preventDefault();
        trigger.current?.focus({ preventScroll: true });
      }}
      onOpenChange={changeOpen}
    >
      {source ? <Back context={context} onBack={back} /> : null}
      {source ? <SourceDetails context={context} source={source} /> : null}
      {!source && selected ? <StatementDetails context={context} row={selected.row} onSource={setSource} /> : null}
    </Sheet>
  );
}

function Back({ context, onBack }: { context: PanelProps["context"]; onBack: () => void }) {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <Button variant="ghost" fit onClick={onBack}>
      {t("back")}
    </Button>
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
  const close = () => {
    setSelected(null);
  };
  return (
    <>
      {groups ? <PageStatements rows={groups.page} options={options} open={setSelected} /> : null}
      {dependents.length > 0 ? (
        <section>
          <h2 className="text-section">{t("dependents")}</h2>
          <StatementGroups options={options} rows={dependents} open={setSelected} />
        </section>
      ) : null}
      <Panel context={context} selected={selected} close={close} />
    </>
  );
}

export default function EvidencePanel({ context, props }: UiReactComponentProps<Props>): ReactElement | null {
  return props ? <Contents key={props.page} context={context} options={props} /> : null;
}
