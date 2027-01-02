import { useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import {
  loadQueryHrefs,
  readPresentation,
  relationSources,
  targetHref,
  parseTarget,
  type ObjectRef,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiDiagramFrameProps,
  type UiPageHeaderProps,
  type UiObjectModel,
  type UiPresentation,
  type UiRelationSourceMap,
} from "@madarch/contract-ui";
import { aroundDiagramTargets, buildAroundDiagramEngines, type AroundDiagramGroup } from "./around-diagram.ts";
import { relationLabel, t } from "./messages.ts";
import { headerKeyProperty } from "./key-copy.tsx";
import { bodyItemShownInTitle, isStatementGroundingRelation } from "./model.ts";

type UiObjectRelation = UiObjectModel["relations"][number];

const GROUP_PAGE_SIZE = 20;

interface RelationGroup {
  readonly id: string;
  readonly direction: "out" | "in";
  readonly relationKey: string;
  readonly relationLabel: string;
  readonly diagramRelationLabel: string;
  readonly entityKind: string;
  readonly label: string;
  readonly displayLabel: string;
  readonly items: readonly UiObjectRelation[];
}

function collectionLabel(context: UiComponentContext, entityKind: string): string | undefined {
  const op = context.operations.find((item) => item.entityKind === entityKind && item.collection?.label);
  return op?.collection?.label;
}

type RelationBucket = Omit<RelationGroup, "id" | "displayLabel"> & {
  readonly seenTargets: Set<string>;
  readonly items: UiObjectRelation[];
};

function createRelationGroup(
  context: UiComponentContext,
  rel: UiObjectRelation,
  sources: UiRelationSourceMap,
  preset: UiPresentation | undefined,
  owner?: string,
): RelationBucket {
  const direction = rel.direction === "out" ? "forward" : "inverse";
  const relationTitle = relationLabel(rel.key, direction, sources, preset, owner);
  const diagramRelationLabel =
    direction === "forward" ? relationTitle : relationLabel(rel.key, "forward", sources, preset, owner);
  return {
    direction: rel.direction,
    relationKey: rel.key,
    relationLabel: relationTitle,
    diagramRelationLabel,
    entityKind: rel.target.entityKind,
    label: collectionLabel(context, rel.target.entityKind) ?? relationTitle,
    seenTargets: new Set(),
    items: [],
  };
}

function finalizeRelationGroups(map: ReadonlyMap<string, RelationBucket>): readonly RelationGroup[] {
  const labelCounts = new Map<string, number>();
  for (const g of map.values()) labelCounts.set(g.label, (labelCounts.get(g.label) ?? 0) + 1);
  return [...map.entries()]
    .map(([id, g]) => ({
      id,
      direction: g.direction,
      relationKey: g.relationKey,
      relationLabel: g.relationLabel,
      diagramRelationLabel: g.diagramRelationLabel,
      entityKind: g.entityKind,
      label: g.label,
      items: g.items,
      displayLabel:
        (labelCounts.get(g.label) ?? 0) > 1 && g.relationLabel !== g.label
          ? `${g.label} (${g.relationLabel})`
          : g.label,
    }))
    .sort((a, b) => b.items.length - a.items.length || a.displayLabel.localeCompare(b.displayLabel));
}

const isDiagramRelation = (relation: UiObjectRelation): boolean => !isStatementGroundingRelation(relation);

function groupRelations(
  context: UiComponentContext,
  model: UiObjectModel,
  sources: UiRelationSourceMap,
  preset: UiPresentation | undefined,
  diagram: boolean,
): readonly RelationGroup[] {
  const map = new Map<string, RelationBucket>();
  for (const rel of model.relations) {
    if (diagram && !isDiagramRelation(rel)) continue;
    const id = `${rel.direction}:${rel.key}:${rel.target.entityKind}`;
    let group = map.get(id);
    if (!group) {
      group = createRelationGroup(context, rel, sources, preset, model.owner);
      map.set(id, group);
    }
    if (!group.seenTargets.has(rel.target.id)) {
      group.seenTargets.add(rel.target.id);
      group.items.push(rel);
    }
  }
  return finalizeRelationGroups(map);
}
export function groupListHref(
  context: UiComponentContext,
  queryHrefs: ReadonlyMap<string, string>,
  origin: ObjectRef,
  group: Pick<RelationGroup, "entityKind" | "relationKey" | "direction">,
): string | undefined {
  const listOp = context.operations.find(
    (op) => op.entityKind === group.entityKind && op.collection && queryHrefs.has(op.name),
  );
  const href = listOp && queryHrefs.get(listOp.name);
  const target = href ? parseTarget(href) : undefined;
  return target?.kind === "object"
    ? targetHref({ ...target, relationScope: { origin, key: group.relationKey, direction: group.direction } })
    : undefined;
}

function AroundGroupRow({
  context,
  group,
  listHref,
}: {
  readonly context: UiComponentContext;
  readonly group: RelationGroup;
  readonly listHref?: string;
}): ReactElement {
  const heading = `${group.displayLabel} · ${new Intl.NumberFormat().format(group.items.length)}`;
  const collection = context.operations.find((op) => op.entityKind === group.entityKind && op.collection)?.collection;
  const badge = group.displayLabel !== group.label ? group.displayLabel : (collection?.idPrefix ?? collection?.label);
  const list = listHref ? { href: listHref, label: heading } : undefined;
  return (
    <div tabIndex={-1} data-around-group={group.id} data-around-count={String(group.items.length)}>
      <AroundGroupItems context={context} items={group.items} badge={badge} list={list} />
    </div>
  );
}

type GroupListLink = { readonly href: string; readonly label: string };

function AroundGroupItems({
  context,
  items,
  badge,
  list,
}: {
  readonly context: UiComponentContext;
  readonly items: readonly UiObjectRelation[];
  readonly badge: string | undefined;
  readonly list?: GroupListLink | undefined;
}) {
  const [visibleCount, setVisibleCount] = useState(GROUP_PAGE_SIZE);
  const visible = items.slice(0, visibleCount);
  const remaining = items.length - visible.length;
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <>
      <RelationRows context={context} items={visible} badge={badge} list={list} />
      {remaining > 0 ? (
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => {
              setVisibleCount((prev) => prev + GROUP_PAGE_SIZE);
            }}
          >
            {t("show-more", { remaining: new Intl.NumberFormat().format(remaining) })}
          </Button>
        </div>
      ) : null}
    </>
  );
}

interface RelationRowsProps {
  readonly context: UiComponentContext;
  readonly items: readonly UiObjectRelation[];
  readonly badge: string | undefined;
  readonly list?: GroupListLink | undefined;
}

function RelationBadge({
  context,
  idx,
  badge,
  list,
}: {
  readonly context: UiComponentContext;
  readonly idx: number;
  readonly badge: string | undefined;
  readonly list?: GroupListLink | undefined;
}) {
  const Badge = context.component<UiBadgeProps>("ui.badge");
  const Button = context.component<UiButtonProps>("ui.button");
  if (idx === 0 && list) {
    return (
      <Button
        variant="outline"
        size="content"
        className="px-1.5 py-0.5 text-meta"
        href={list.href}
        aria-label={`${t("open-list")}: ${list.label}`}
        title={list.label}
        data-testid="around-list-link"
      >
        {badge ?? t("open-list")}
      </Button>
    );
  }
  return badge ? <Badge variant="outline">{badge}</Badge> : null;
}

function RelationRows({ context, items, badge, list }: RelationRowsProps) {
  return (
    <ul className="m-0 grid list-none grid-cols-[max-content_minmax(0,1fr)] gap-x-2 gap-y-1 p-0">
      {items.map((rel, idx) => (
        <li
          key={`${rel.target.id}:${String(idx)}`}
          className="col-span-2 grid min-w-0 grid-cols-subgrid items-baseline text-small"
        >
          <div className="justify-self-start">
            <RelationBadge context={context} idx={idx} badge={badge} list={list} />
          </div>
          <div className="min-w-0 [overflow-wrap:anywhere]">
            <a
              href={targetHref({ kind: "object", ref: rel.target })}
              className="min-w-0 border-b-0 text-ink hover:underline underline-offset-2 [overflow-wrap:anywhere]"
            >
              {rel.label}
            </a>
            {rel.note ? <p className="m-0 text-muted">{rel.note}</p> : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function useAroundQueryHrefs(
  context: UiComponentContext,
  groupCount: number,
  initialQueryHrefs?: ReadonlyMap<string, string>,
) {
  const [loadedQueryHrefs, setLoadedQueryHrefs] = useState<ReadonlyMap<string, string>>(() => new Map());

  useEffect(() => {
    if (initialQueryHrefs || groupCount === 0) return;
    const ctrl = new AbortController();
    const signal = AbortSignal.any([context.signal, ctrl.signal]);
    void loadQueryHrefs(context.operations, context.invoke, signal)
      .then((hrefs) => {
        if (!signal.aborted) setLoadedQueryHrefs(hrefs);
      })
      .catch(() => undefined);
    return () => {
      ctrl.abort();
    };
  }, [context, initialQueryHrefs, groupCount]);

  return initialQueryHrefs ?? loadedQueryHrefs;
}

function toAroundDiagramGroup(group: RelationGroup): AroundDiagramGroup {
  return {
    direction: group.direction,
    label: group.label,
    count: group.items.length,
    relationLabel: group.diagramRelationLabel,
    items: group.items.map((rel) => ({
      id: `${rel.target.entityKind}:${rel.target.id}`,
      label: rel.label.trim() || rel.target.id,
      relationLabel: group.diagramRelationLabel,
    })),
  };
}

function focusAroundGroup(root: HTMLElement | null, groupId: string): void {
  const page = root?.closest(".ui-object-page");
  if (!page) return;
  const row = [...page.querySelectorAll<HTMLElement>("[data-around-group]")].find(
    (element) => element.dataset.aroundGroup === groupId && element.closest(".ui-object-page") === page,
  );
  row?.focus({ preventScroll: true });
  row?.scrollIntoView({ block: "nearest" });
}

function activateAroundNode(root: HTMLElement | null, groups: readonly RelationGroup[], key?: string): void {
  if (!key) return;
  if (key.startsWith("item:")) {
    const target = groups.flatMap((group) => group.items).find((rel) => targetKeyOf(rel) === key.slice(5))?.target;
    if (target) window.location.hash = targetHref({ kind: "object", ref: target });
    return;
  }
  if (!key.startsWith("group:")) return;
  const group = groups[Number(key.slice(6))];
  if (group) focusAroundGroup(root, group.id);
}

function useCompactViewport(): boolean {
  const [compact, setCompact] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 740px)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;
    const mq = window.matchMedia("(max-width: 740px)");
    const onChange = (e: MediaQueryListEvent) => {
      setCompact(e.matches);
    };
    setCompact(mq.matches);
    mq.addEventListener("change", onChange);
    return () => {
      mq.removeEventListener("change", onChange);
    };
  }, []);
  return compact;
}

function AroundDiagram({
  context,
  title,
  groups,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly groups: readonly RelationGroup[];
}) {
  const DiagramFrame = context.component<UiDiagramFrameProps>("ui.diagram-frame");
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const diagramTitle = t("around-diagram");
  const compact = useCompactViewport();
  const mermaidDirection = compact ? "TD" : "LR";
  const input = useMemo(() => groups.map(toAroundDiagramGroup), [groups]);
  const engines = useMemo(
    () => buildAroundDiagramEngines(title, diagramTitle, input, mermaidDirection),
    [title, diagramTitle, input, mermaidDirection],
  );
  const nodeKeys = useMemo(() => aroundDiagramTargets(input), [input]);
  const root = useRef<HTMLDivElement>(null);
  const mermaidSource = engines.find((engine) => engine.id === "mermaid")?.source ?? "";
  return (
    <div ref={root} className="min-w-0" data-around-diagram="1" tabIndex={-1}>
      <Header variant="section" title={diagramTitle} />
      <DiagramFrame
        title={diagramTitle}
        format="mermaid"
        source={mermaidSource}
        engines={engines}
        defaultEngine="mermaid"
        onActivate={({ type, id }) => {
          if (type === "node") activateAroundNode(root.current, groups, nodeKeys.get(id));
        }}
        hideTitle
      />
    </div>
  );
}

const targetKeyOf = (rel: UiObjectRelation): string => `${rel.target.entityKind}:${rel.target.id}`;

function groupSection(group: RelationGroup, sections?: UiObjectModel["schema"]["relationSections"]) {
  return sections?.[`${group.direction}:${group.relationKey}`] ?? (group.direction === "in" ? "backlinks" : "context");
}

function collectContextTargets(
  groups: readonly RelationGroup[],
  sections?: UiObjectModel["schema"]["relationSections"],
): Set<string> {
  const targets = new Set<string>();
  for (const group of groups) {
    if (groupSection(group, sections) === "context") {
      for (const rel of group.items) targets.add(targetKeyOf(rel));
    }
  }
  return targets;
}

function dedupeBacklinks(
  groups: readonly RelationGroup[],
  sections?: UiObjectModel["schema"]["relationSections"],
): readonly RelationGroup[] {
  const contextTargets = collectContextTargets(groups, sections);
  if (!contextTargets.size) return groups;
  return groups.flatMap((group) => {
    if (groupSection(group, sections) !== "backlinks") return [group];
    const items = group.items.filter((rel) => !contextTargets.has(targetKeyOf(rel)));
    return items.length ? [{ ...group, items }] : [];
  });
}

function AroundGroupRows({
  sections,
  context,
  groups,
  queryHrefs,
  origin,
}: {
  readonly context: UiComponentContext;
  readonly sections?: UiObjectModel["schema"]["relationSections"];
  readonly groups: readonly RelationGroup[];
  readonly queryHrefs: ReadonlyMap<string, string>;
  readonly origin: ObjectRef;
}) {
  const deduped = dedupeBacklinks(groups, sections);
  return (["context", "implementation", "backlinks", "mentions"] as const).map((section) => (
    <AroundDirectionRows
      key={section}
      context={context}
      section={section}
      groups={deduped.filter((group) => groupSection(group, sections) === section)}
      queryHrefs={queryHrefs}
      origin={origin}
    />
  ));
}

function sectionTitle(section: "context" | "implementation" | "backlinks" | "mentions"): string {
  switch (section) {
    case "context":
      return t("relation-section-context");
    case "implementation":
      return t("relation-section-implementation");
    case "backlinks":
      return t("relation-section-backlinks");
    case "mentions":
      return t("relation-section-mentions");
  }
}

function AroundDirectionRows({
  context,
  groups,
  queryHrefs,
  origin,
  section,
}: Parameters<typeof AroundGroupRows>[0] & { section: "context" | "implementation" | "backlinks" | "mentions" }) {
  if (!groups.length) return null;
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  return (
    <>
      <Header variant="section" title={sectionTitle(section)} />
      {groups.map((group) => {
        const listHref = groupListHref(context, queryHrefs, origin, group);
        return <AroundGroupRow key={group.id} context={context} group={group} {...(listHref ? { listHref } : {})} />;
      })}
    </>
  );
}

function useAroundGroups(context: UiComponentContext, model: UiObjectModel, diagram = false) {
  const sources = useMemo(() => relationSources(context.operations), [context.operations]);
  const preset = useMemo(() => readPresentation(context.props?.presentation), [context.props?.presentation]);
  return useMemo(
    () => groupRelations(context, model, sources, preset, diagram),
    [context, model, sources, preset, diagram],
  );
}

export function ObjectRelationsDiagram({
  context,
  model,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
}) {
  if (!canShowDiagram(context, model)) return null;
  return <ObjectRelationsDiagramContent context={context} model={model} />;
}

function ObjectRelationsDiagramContent({
  context,
  model,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
}) {
  const groups = useAroundGroups(context, model, true);
  const key = model.body.some(bodyItemShownInTitle) ? headerKeyProperty(model) : undefined;
  return <AroundDiagram context={context} title={key?.value ?? model.title} groups={groups} />;
}

export function AroundRelations({
  context,
  model,
  queryHrefs: initialQueryHrefs,
  linkAction,
  showDiagramJump = true,
}: {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly queryHrefs?: ReadonlyMap<string, string>;
  readonly showDiagramJump?: boolean;
  readonly linkAction?: ReactElement | undefined;
}): ReactElement | null {
  const groups = useAroundGroups(context, model);
  const queryHrefs = useAroundQueryHrefs(context, groups.length, initialQueryHrefs);
  return (
    <AroundPanel
      context={context}
      model={model}
      groups={groups}
      queryHrefs={queryHrefs}
      linkAction={linkAction}
      showDiagramJump={showDiagramJump}
    />
  );
}

interface AroundPanelProps {
  readonly context: UiComponentContext;
  readonly model: UiObjectModel;
  readonly groups: readonly RelationGroup[];
  readonly queryHrefs: ReadonlyMap<string, string>;
  readonly showDiagramJump?: boolean;
  readonly linkAction?: ReactElement | undefined;
}

function jumpToAroundDiagram(target: HTMLElement): void {
  const page = target.closest(".ui-object-page");
  const diagram = Array.from(page?.querySelectorAll<HTMLElement>("[data-around-diagram]") ?? []).find(
    (element) => element.closest(".ui-object-page") === page,
  );
  if (!diagram) return;
  diagram.focus({ preventScroll: true });
  diagram.scrollIntoView({ block: "start" });
}

const handleDiagramJump: NonNullable<UiButtonProps["onClick"]> = (event) => {
  if (event instanceof Object && "currentTarget" in event && event.currentTarget instanceof HTMLElement) {
    jumpToAroundDiagram(event.currentTarget);
  }
};

function canShowDiagram(context: UiComponentContext, model: UiObjectModel): boolean {
  return context.hasReactComponent?.("ui.diagram-frame") === true && model.relations.some(isDiagramRelation);
}

function AroundPanel({ context, model, groups, queryHrefs, linkAction, showDiagramJump }: AroundPanelProps) {
  const Header = context.component<UiPageHeaderProps>("ui.page-header");
  const Button = context.component<UiButtonProps>("ui.button");
  const canJump = showDiagramJump && canShowDiagram(context, model);
  const actions = (
    <>
      {canJump ? (
        <Button type="button" variant="ghost" size="sm" onClick={handleDiagramJump}>
          {t("jump-to-around-diagram")}
        </Button>
      ) : null}
      {linkAction}
    </>
  );
  return (
    <section data-region="relations" data-around="1" className="flex flex-col gap-3">
      <Header
        variant="section"
        title={t("around")}
        titleControl={<span className="text-small font-normal tabular-nums text-muted">{model.relations.length}</span>}
        className="border-b border-line pb-2 min-[741px]:pe-9"
        actions={actions}
      />
      {!groups.length ? <p className="m-0 text-small text-muted">{t("no-relations")}</p> : null}
      <AroundGroupRows
        sections={model.schema.relationSections}
        context={context}
        groups={groups}
        queryHrefs={queryHrefs}
        origin={model.ref}
      />
    </section>
  );
}
