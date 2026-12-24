import { useMemo, useState, type ReactElement } from "react";
import {
  readPresentation,
  relationSources,
  targetHref,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDiagramFrameProps,
  type UiObjectModel,
  type UiPresentation,
  type UiRelationSourceMap,
} from "@madarch/contract-ui";
import { relationLabel, t } from "./messages.ts";

type UiObjectRelation = UiObjectModel["relations"][number];

const GROUP_PAGE_SIZE = 20;

interface RelationGroup {
  readonly id: string;
  readonly direction: "out" | "in";
  readonly relationKey: string;
  readonly entityKind: string;
  readonly label: string;
  readonly items: readonly UiObjectRelation[];
}

function escapeMermaid(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll('"', "'").replaceAll("\n", " ").trim();
}

function collectionLabel(context: UiComponentContext, entityKind: string): string | undefined {
  const op = context.operations.find((item) => item.entityKind === entityKind && item.collection?.label);
  return op?.collection?.label;
}

function groupLabel(
  context: UiComponentContext,
  rel: UiObjectRelation,
  sources: UiRelationSourceMap,
  preset: UiPresentation | undefined,
): string {
  const colLabel = collectionLabel(context, rel.target.entityKind);
  if (colLabel) return colLabel;
  const dir = rel.direction === "out" ? "forward" : "inverse";
  return relationLabel(rel.key, dir, sources, preset);
}

function groupRelations(
  context: UiComponentContext,
  relations: readonly UiObjectRelation[],
  sources: UiRelationSourceMap,
  preset: UiPresentation | undefined,
): readonly RelationGroup[] {
  const map = new Map<
    string,
    { direction: "out" | "in"; relationKey: string; entityKind: string; label: string; items: UiObjectRelation[] }
  >();
  for (const rel of relations) {
    const id = `${rel.direction}:${rel.key}:${rel.target.entityKind}`;
    let group = map.get(id);
    if (!group) {
      group = {
        direction: rel.direction,
        relationKey: rel.key,
        entityKind: rel.target.entityKind,
        label: groupLabel(context, rel, sources, preset),
        items: [],
      };
      map.set(id, group);
    }
    group.items.push(rel);
  }
  return [...map.entries()]
    .map(([id, g]) => ({ id, ...g }))
    .sort((a, b) => b.items.length - a.items.length || a.label.localeCompare(b.label));
}

function buildAroundMermaid(title: string, groups: readonly RelationGroup[]): string {
  const lines = ["graph LR", `  center["${escapeMermaid(title)}"]`];
  const numberFmt = new Intl.NumberFormat();
  for (const [index, group] of groups.entries()) {
    const nodeId = `g${String(index)}`;
    const count = numberFmt.format(group.items.length);
    const label = `${escapeMermaid(group.label)} · ${count}`;
    lines.push(`  ${nodeId}["${label}"]`);
    if (group.direction === "out") lines.push(`  center --> ${nodeId}`);
    else lines.push(`  ${nodeId} --> center`);
  }
  return lines.join("\n");
}

function AroundGroupRow({
  context,
  group,
  sources,
  preset,
}: {
  readonly context: UiComponentContext;
  readonly group: RelationGroup;
  readonly sources: UiRelationSourceMap;
  readonly preset: UiPresentation | undefined;
}): ReactElement {
  const [visibleCount, setVisibleCount] = useState(GROUP_PAGE_SIZE);
  const countText = useMemo(() => new Intl.NumberFormat().format(group.items.length), [group.items.length]);
  const dir = group.direction === "out" ? "forward" : "inverse";
  const relTitle = relationLabel(group.relationKey, dir, sources, preset);
  const visible = group.items.slice(0, visibleCount);
  const remaining = group.items.length - visible.length;
  const heading = `${group.label} · ${countText}`;

  const content = (
    <div className="flex flex-col gap-2" data-around-group={group.id} data-around-count={String(group.items.length)}>
      <div className="flex flex-wrap items-center gap-2 text-meta text-muted">
        {context.hasReactComponent?.("ui.badge") !== false ? (
          (() => {
            const Badge = context.component<UiBadgeProps>("ui.badge");
            return <Badge variant="outline">{relTitle}</Badge>;
          })()
        ) : (
          <span>{relTitle}</span>
        )}
      </div>
      <ul className="m-0 list-none space-y-1 p-0">
        {visible.map((rel, idx) => (
          <li key={`${rel.target.id}:${String(idx)}`} className="text-small">
            <a href={targetHref({ kind: "object", ref: rel.target })} className="text-ink underline underline-offset-2">
              {rel.label}
            </a>
          </li>
        ))}
      </ul>
      {remaining > 0 ? (
        <div>
          {context.hasReactComponent?.("ui.button") !== false ? (
            (() => {
              const Button = context.component<UiButtonProps>("ui.button");
              return (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setVisibleCount((prev) => prev + GROUP_PAGE_SIZE);
                  }}
                >
                  {t("show-more", { count: new Intl.NumberFormat().format(remaining) })}
                </Button>
              );
            })()
          ) : (
            <button
              type="button"
              className="text-small text-ink underline"
              onClick={() => {
                setVisibleCount((prev) => prev + GROUP_PAGE_SIZE);
              }}
            >
              {t("show-more", { count: new Intl.NumberFormat().format(remaining) })}
            </button>
          )}
        </div>
      ) : null}
    </div>
  );

  if (context.hasReactComponent?.("ui.disclosure") !== false) {
    const Disclosure = context.component<{ readonly label: string; readonly children?: ReactElement }>("ui.disclosure");
    return <Disclosure label={heading}>{content}</Disclosure>;
  }
  return (
    <details className="rounded-[var(--radius-card)] border border-line bg-[var(--surface-card)] p-3 text-ink">
      <summary className="cursor-pointer text-small font-medium text-ink">{heading}</summary>
      <div className="mt-2 min-w-0 text-small text-secondary">{content}</div>
    </details>
  );
}

export function AroundRelations({
  context,
  model,
  headingClass,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly headingClass: string;
}): ReactElement | null {
  const sources = useMemo(() => relationSources(context.operations), [context.operations]);
  const preset = useMemo(() => readPresentation(context.props?.presentation), [context.props?.presentation]);
  const groups = useMemo(
    () => groupRelations(context, model.relations, sources, preset),
    [context, model.relations, sources, preset],
  );
  const mermaid = useMemo(() => buildAroundMermaid(model.title, groups), [model.title, groups]);

  if (groups.length === 0) return null;

  const canDiagram = context.hasReactComponent?.("ui.diagram-frame") === true;
  return (
    <section data-region="relations" data-around="1" className="flex flex-col gap-3">
      <h2 className={headingClass}>{t("around")}</h2>
      <div className={canDiagram ? "grid min-w-0 grid-cols-1 gap-3 lg:grid-cols-2" : "flex flex-col gap-2"}>
        <div className="flex min-w-0 flex-col gap-2">
          {groups.map((group) => (
            <AroundGroupRow key={group.id} context={context} group={group} sources={sources} preset={preset} />
          ))}
        </div>
        {canDiagram ? (
          <div className="min-w-0" data-around-diagram="1">
            {(() => {
              const DiagramFrame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
              return <DiagramFrame title={t("around-diagram")} format="mermaid" source={mermaid} />;
            })()}
          </div>
        ) : null}
      </div>
    </section>
  );
}
