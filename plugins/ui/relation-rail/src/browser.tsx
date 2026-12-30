import { useState, type ReactElement } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiComponentContext,
  type UiReactComponentProps,
  type UiRelationRailGroup,
  type UiRelationRailItem,
  type UiRelationRailProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

function RailToggleIcon({ collapsed }: { readonly collapsed: boolean }): ReactElement {
  return (
    <svg
      viewBox="0 0 20 20"
      width="18"
      height="18"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      aria-hidden="true"
      className={collapsed ? "scale-x-[-1]" : undefined}
    >
      <rect x="2" y="3" width="16" height="14" rx="2" />
      <path d="M12 3v14M6 7l3 3-3 3" />
    </svg>
  );
}

function TargetLink({ item }: { readonly item: UiRelationRailItem }): ReactElement {
  if (!item.targetHref) return <span className="font-medium text-ink">{item.targetLabel}</span>;
  return (
    <a
      href={item.targetHref}
      className="font-medium text-ink underline decoration-[var(--link-underline)] underline-offset-[3px] [overflow-wrap:anywhere] hover:decoration-current focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text)]"
    >
      {item.targetLabel}
    </a>
  );
}

function RelationRow({
  context,
  item,
}: {
  readonly context: UiComponentContext;
  readonly item: UiRelationRailItem;
}): ReactElement {
  const Badge = context.hasReactComponent?.("ui.badge") ? context.component<UiBadgeProps>("ui.badge") : undefined;
  return (
    <li className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1 text-[14px] leading-[1.45]">
      <span className="min-w-0 [overflow-wrap:anywhere]">
        {item.direction === "inverse" ? (
          <>
            <TargetLink item={item} />
            <span className="text-secondary">{` → ${item.predicate}`}</span>
          </>
        ) : (
          <>
            <span className="text-secondary">{`${item.predicate} → `}</span>
            <TargetLink item={item} />
          </>
        )}
      </span>
      {item.roleLabels?.length ? (
        <span className="flex shrink-0 flex-wrap items-center gap-1">
          {item.roleLabels.map((role) =>
            Badge ? (
              <Badge key={role} variant="outline">
                {role}
              </Badge>
            ) : (
              <span
                key={role}
                className="rounded-[var(--radius-control)] border border-line px-1.5 text-meta text-muted"
              >
                {role}
              </span>
            ),
          )}
        </span>
      ) : null}
    </li>
  );
}

function RailGroup({
  context,
  group,
}: {
  readonly context: UiComponentContext;
  readonly group: UiRelationRailGroup;
}): ReactElement {
  const Badge = context.hasReactComponent?.("ui.badge") ? context.component<UiBadgeProps>("ui.badge") : undefined;
  return (
    <section className="grid min-w-0 gap-2" data-relation-group={group.id}>
      <h3 className="m-0 flex items-center gap-2 font-sans text-[14px] font-semibold leading-[1.4] text-ink">
        <span>{group.title}</span>
        {Badge ? (
          <Badge variant="outline">{String(group.items.length)}</Badge>
        ) : (
          <span className="rounded-[var(--radius-control)] bg-[var(--surface-soft)] px-1.5 text-[12px] font-medium tabular-nums text-secondary">
            {String(group.items.length)}
          </span>
        )}
      </h3>
      {group.items.length ? (
        <ul className="m-0 grid list-none gap-1.5 p-0">
          {group.items.map((item) => (
            <RelationRow key={item.key} context={context} item={item} />
          ))}
        </ul>
      ) : group.empty ? (
        <p className="m-0 text-[13px] leading-[1.45] text-muted">{group.empty}</p>
      ) : null}
      {group.note ? <p className="m-0 text-[13px] leading-[1.45] text-secondary">{group.note}</p> : null}
    </section>
  );
}

export default function RelationRailPlugin({
  context,
  props,
}: UiReactComponentProps<UiRelationRailProps>): ReactElement {
  const raw = (props ?? context.props ?? { groups: [] }) as UiRelationRailProps;
  const [expanded, setExpanded] = useState(raw.defaultExpanded ?? true);
  const title = raw.title ?? t("title");
  const expandLabel = raw.expandLabel ?? t("expand");
  const collapseLabel = raw.collapseLabel ?? t("collapse");
  const testId = raw.testId ?? raw["data-testid"] ?? "relation-rail";
  const state = expanded ? "expanded" : "collapsed";

  return (
    <aside
      data-testid={testId}
      data-state={state}
      className={cn(
        "ui-relation-rail rr-panel relative min-h-[36px] min-w-0 font-sans text-[14px] leading-[1.5] text-ink",
        raw.className,
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={expanded ? collapseLabel : expandLabel}
        data-testid={`${testId}-toggle`}
        onClick={() => setExpanded((prev) => !prev)}
        className="absolute right-0 top-[-3px] hidden min-h-[34px] cursor-pointer items-center gap-2 rounded-[var(--radius-control)] border-0 bg-transparent px-2 font-medium text-secondary hover:bg-[var(--bg-chrome)] hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--text)] min-[1041px]:inline-flex"
      >
        <RailToggleIcon collapsed={!expanded} />
        <span className={expanded ? "sr-only" : undefined}>{expandLabel}</span>
      </button>
      <div
        data-testid={`${testId}-content`}
        className={cn("grid min-w-0 gap-[22px]", !expanded && "min-[1041px]:hidden")}
      >
        <h2 className="m-0 font-sans text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink min-[1041px]:pr-10">
          {title}
        </h2>
        {raw.groups.map((group) => (
          <RailGroup key={group.id} context={context} group={group} />
        ))}
      </div>
    </aside>
  );
}
