import { followRecord } from "./record-navigation.ts";
import { usePathGroups } from "./path-group-state.ts";
import { useState, type ReactElement } from "react";
import type { UiButtonProps } from "@madarch/contract-ui";
import { t } from "./messages.ts";
import { buildTree, measure, tileSpan, type Folder } from "./projection.ts";
import { Board, keys, RecordLink, type ProjectionViewProps as Props } from "./projection-board.tsx";
import { buildTableProps } from "./use-collection.ts";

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
  const Card = p.context.component("ui.card");
  return (
    <div className="grid grid-cols-12 gap-1">
      {[...current.folders.values()].map((child) => (
        <Card
          key={child.name}
          variant="tile"
          className={tileSpan(child.weight, current.weight)}
          content={
            <Button
              variant="ghost"
              size="content"
              className="max-w-full whitespace-normal [overflow-wrap:anywhere]"
              onClick={() => {
                open(child.name);
              }}
            >
              {t("folder-count", { name: child.label, size: child.count })}
            </Button>
          }
        />
      ))}
      {current.rows.map((row, index) => (
        <Card
          key={keys(p.target, row, index)}
          variant="tile"
          className={tileSpan(measure(row, p.projection.measure), current.weight)}
          content={<RecordLink {...p} row={row} />}
        />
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
    <div
      className="min-w-0 w-full"
      onClick={(event) => {
        followRecord(event, p.context.scroll);
      }}
    >
      <Table {...buildTableProps(p.target, p.rows, p.context)} {...inspect} />
    </div>
  );
}
