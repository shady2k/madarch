import type { PathGroup } from "./path-groups.ts";
import { usePathGroups } from "./path-group-state.ts";
import { useMemo, useState, type ReactElement } from "react";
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
}

function RecordLink({ context, target, row }: Pick<Props, "context" | "target"> & { readonly row: Row }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const id = row[target.metadata.detail?.idField ?? "id"];
  const label = text(row[target.metadata.columns[0] ?? "title"] ?? row.title ?? row.path ?? id);
  if (typeof id !== "string") return <span className="break-all">{label}</span>;
  return (
    <Button
      variant="ghost"
      size="content"
      className="max-w-full whitespace-normal break-all"
      onClick={() => {
        const scroll = document.querySelector(".shell-scroll");
        history.replaceState({ ...history.state, collectionScroll: scroll?.scrollTop }, "");
        location.hash = hashHref("collection", target.operation, id);
      }}
    >
      {label}
    </Button>
  );
}

function keys(target: ResolvedCollection, row: Row, index: number): string {
  return text(row[target.metadata.detail?.idField ?? "id"] ?? index);
}

function Board({ context, target, projection, rows }: Props): ReactElement {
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
  return (
    <div className="flex gap-3 overflow-x-auto">
      {[...columns].map((value) => (
        <section key={value} className="flex min-w-56 flex-1 flex-col gap-2 rounded-md border border-line p-3">
          <h3>{value ? enumLabel(target.prefix, target.metadata.locales, value) : t("unassigned")}</h3>
          {buckets.get(value)?.map((row, index) => (
            <Card key={keys(target, row, index)} content={<RecordLink context={context} target={target} row={row} />} />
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
  return (
    <div className="flex flex-col gap-2">
      {path.length > 0 && (
        <Button
          variant="outline"
          onClick={() => {
            setPath(path.slice(0, -1));
          }}
        >
          {t("parent-folder")}
        </Button>
      )}
      <FolderTiles
        {...p}
        folder={current}
        open={(name) => {
          setPath([...path, name]);
        }}
      />
    </div>
  );
}

function FolderTiles({
  folder: current,
  open,
  ...p
}: FolderProps & {
  readonly open: (name: string) => void;
}): ReactElement {
  const Button = p.context.component<UiButtonProps>("ui.button");
  return (
    <div className="grid grid-cols-12 gap-1">
      {[...current.folders.values()].map((child) => (
        <div
          key={child.name}
          className={`min-w-0 rounded-md border border-line p-1 ${tileSpan(child.weight, current.weight)}`}
        >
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
          className={`min-w-0 rounded-md border border-line p-1 ${tileSpan(measure(row, p.projection.measure), current.weight)}`}
        >
          <RecordLink {...p} row={row} />
        </div>
      ))}
    </div>
  );
}

function Paths(p: Props): ReactElement {
  const {
    caps: { path, keyEdge },
  } = p.projection;
  const result = usePathGroups(p.context, keyEdge);
  if (result === null) return <p role="status" className="m-0 text-small text-muted">{t("loading")}</p>;
  return (
    <>
      {result?.incomplete ? <p role="status" className="m-0 text-small text-muted">{t("path-groups-incomplete")}</p> : null}
      <PathProjection {...p} groups={result?.groups} />
    </>
  );
}

function PathProjection(p: Props & { groups: ReadonlyMap<string, PathGroup> | undefined }): ReactElement {
  const { measure, caps: { path } } = p.projection;
  const tree = useMemo(() => buildTree(p.rows, path ?? "", measure, p.groups), [p.rows, path, measure, p.groups]);
  return p.projection.view === "tree" ? (
    <TreeFolder {...p} folder={tree} />
  ) : (
    <Treemap key={p.projection.measure} {...p} folder={tree} />
  );
}

export function ProjectionView(p: Props): ReactElement {
  if (p.projection.view === "board") return <Board {...p} />;
  if (p.projection.view !== "list") return <Paths {...p} />;
  const Table = p.context.component("ui.table");
  return <Table {...buildTableProps(p.target, p.rows)} />;
}
