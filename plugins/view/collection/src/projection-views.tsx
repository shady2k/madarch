import { followRecord, recordHref } from "./record-navigation.ts";
import { usePathGroups } from "./path-group-state.ts";
import { MobileRecordList } from "./mobile-record-list.tsx";
import { useState, type ReactElement } from "react";
import { enumLabel } from "@madarch/contract-i18n";
import { hashHref, text, type UiButtonProps, type UiComponentContext } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { buildTree, measure, tileSpan, type Folder, type Row } from "./projection.ts";
import type { Projection } from "./projection-state.ts";
import { buildTableProps, type ResolvedCollection } from "./use-collection.ts";

interface Props {
  readonly context: UiComponentContext;
  readonly target: ResolvedCollection;
  readonly projection: Projection;
  readonly rows: readonly Row[];
  readonly onInspect?: (selection: { row: Row; column: string; value: unknown }) => void;
}

type RecordLinkProps = Pick<Props, "context" | "target" | "onInspect"> & { readonly row: Row };
const rowLabel = (row: Row, column: string, id: unknown) => text(row[column] ?? row.title ?? row.path ?? id);

function RecordLink({ context, target, row, onInspect }: RecordLinkProps): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const column = target.metadata.columns[0] ?? "title";
  const id = row[target.metadata.detail?.idField ?? "id"];
  const label = rowLabel(row, column, id);
  if (typeof id !== "string" && !onInspect) return <span className="break-all">{label}</span>;
  const onClick = () => {
    if (onInspect) onInspect({ row, column, value: row[column] ?? label });
    else if (typeof id === "string") location.hash = recordHref(hashHref("collection", target.operation, id));
  };
  return (
    <Button
      variant="ghost"
      size="content"
      className="max-w-full whitespace-normal break-all text-left"
      onClick={onClick}
    >
      {label}
    </Button>
  );
}

const keys = (target: ResolvedCollection, row: Row, index: number) =>
  text(row[target.metadata.detail?.idField ?? "id"] ?? index);

function Board({ context, target, projection, rows, onInspect }: Props): ReactElement {
  const buckets = new Map<string, Row[]>();
  for (const row of rows) {
    const key = text(row[projection.column] ?? "");
    const bucket = buckets.get(key) ?? [];
    bucket.push(row);
    buckets.set(key, bucket);
  }
  const column = projection.caps.columns.find(({ name }) => name === projection.column);
  const columns = new Set([...(column?.values ?? []), ...buckets.keys()]);
  const Card = context.component("ui.card");
  const linkBase = { context, target, ...(onInspect ? { onInspect } : {}) };
  return (
    <div className="flex gap-3 overflow-x-auto">
      {[...columns].map((value) => (
        <section key={value} className="flex min-w-56 flex-1 flex-col gap-2 rounded-md border border-line p-3">
          <h3>{value ? enumLabel(target.prefix, target.metadata.locales, value) : t("unassigned")}</h3>
          {buckets.get(value)?.map((row, index) => (
            <Card key={keys(target, row, index)} content={<RecordLink {...linkBase} row={row} />} />
          ))}
        </section>
      ))}
    </div>
  );
}

type FolderProps = Omit<Props, "rows"> & { readonly folder: Folder };

function TreeFolder({ folder, ...p }: FolderProps): ReactElement {
  const Disclosure = p.context.component("ui.disclosure");
  return (
    <div className="flex flex-col gap-2">
      {[...folder.folders.values()].map((child) => (
        <Disclosure key={child.name} label={t("folder-count", { name: child.label, size: child.count })}>
          <TreeFolder {...p} folder={child} />
        </Disclosure>
      ))}
      {folder.rows.map((row, index) => (
        <RecordLink key={keys(p.target, row, index)} {...p} row={row} />
      ))}
    </div>
  );
}

function Treemap({ folder, ...p }: FolderProps): ReactElement {
  const [path, setPath] = useState<readonly string[]>([]);
  const current = path.reduce<Folder | undefined>((parent, name) => parent?.folders.get(name), folder) ?? folder;
  const Button = p.context.component<UiButtonProps>("ui.button");
  const goUp = () => {
    setPath(path.slice(0, -1));
  };
  const open = (name: string) => {
    setPath([...path, name]);
  };
  return (
    <div className="flex flex-col gap-2">
      {path.length > 0 && (
        <Button variant="outline" onClick={goUp}>
          {t("parent-folder")}
        </Button>
      )}
      <FolderTiles {...p} folder={current} open={open} />
    </div>
  );
}

function FolderTiles({
  folder: current,
  open,
  ...p
}: FolderProps & { readonly open: (name: string) => void }): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  const cls = "min-w-0 rounded-md border border-line p-1";
  return (
    <div className="grid grid-cols-12 gap-1">
      {[...current.folders.values()].map((child) => (
        <div key={child.name} className={`${cls} ${tileSpan(child.weight, current.weight)}`}>
          <Button
            variant="ghost"
            size="content"
            className="max-w-full whitespace-normal break-all"
            onClick={() => {
              open(child.name);
            }}
          >
            {t("folder-count", { name: child.label, size: child.count })}
          </Button>
        </div>
      ))}
      {current.rows.map((row, index) => (
        <div
          key={keys(p.target, row, index)}
          className={`${cls} ${tileSpan(measure(row, p.projection.measure), current.weight)}`}
        >
          <RecordLink {...p} row={row} />
        </div>
      ))}
    </div>
  );
}

function Paths(p: Props): ReactElement {
  const {
    measure: m,
    caps: { path, keyEdge },
  } = p.projection;
  const result = usePathGroups(p.context, keyEdge);
  if (result === null) return <p role="status">{t("loading")}</p>;
  const tree = buildTree(p.rows, path ?? "", m, result?.groups);
  return (
    <>
      {result?.incomplete ? <p role="status">{t("path-groups-incomplete")}</p> : null}
      {p.projection.view === "tree" ? <TreeFolder {...p} folder={tree} /> : <Treemap key={m} {...p} folder={tree} />}
    </>
  );
}

export function ProjectionView(p: Props): ReactElement {
  if (p.projection.view === "board") return <Board {...p} />;
  if (p.projection.view !== "list") return <Paths {...p} />;
  const Table = p.context.component("ui.table");
  const inspect = p.onInspect ? { onInspect: p.onInspect } : {};
  return (
    <>
      <MobileRecordList context={p.context} target={p.target} rows={p.rows} {...inspect} />
      <div className="hidden min-w-0 w-full md:block" onClick={followRecord}>
        <Table {...buildTableProps(p.target, p.rows)} {...inspect} />
      </div>
    </>
  );
}
