import { useState, type ReactElement } from "react";
import {
  cn,
  type UiBadgeProps,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type UiRelationRailGroup,
  type UiRelationRailItem,
  type UiRelationRailProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";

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
  const Badge = context.component<UiBadgeProps>("ui.badge");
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
          {item.roleLabels.map((role) => (
            <Badge key={role} variant="outline">
              {role}
            </Badge>
          ))}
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
  const Badge = context.component<UiBadgeProps>("ui.badge");
  return (
    <section className="grid min-w-0 gap-2" data-relation-group={group.id}>
      <h3 className="m-0 flex items-center gap-2 font-sans text-[14px] font-semibold leading-[1.4] text-ink">
        <span>{group.title}</span>
        <Badge variant="outline">{String(group.items.length)}</Badge>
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
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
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
        "ui-relation-rail rr-panel relative flex min-h-[36px] min-w-0 flex-col gap-[22px] font-sans text-[14px] leading-[1.5] text-ink min-[1041px]:max-h-full",
        !expanded && "min-[1041px]:gap-0",
        raw.className,
      )}
    >
      <div
        className={cn(
          "flex min-w-0 shrink-0 items-center justify-between gap-2",
          !expanded && "min-[1041px]:justify-end",
        )}
      >
        <h2
          className={cn(
            "m-0 font-sans text-h2 font-semibold leading-[var(--fs-h2-line)] text-ink",
            !expanded && "min-[1041px]:hidden",
          )}
        >
          {title}
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-label={expanded ? collapseLabel : expandLabel}
          data-testid={`${testId}-toggle`}
          onClick={() => setExpanded((prev) => !prev)}
          className="hidden min-h-[34px] shrink-0 whitespace-nowrap items-center gap-2 px-2 text-secondary hover:text-ink min-[1041px]:inline-flex"
        >
          <Icon name={expanded ? "panel-right-close" : "panel-right-open"} size={18} />
          <span className={expanded ? "sr-only" : undefined}>{expandLabel}</span>
        </Button>
      </div>
      <div
        data-testid={`${testId}-content`}
        className={cn(
          "grid min-h-0 min-w-0 content-start gap-[22px] min-[1041px]:flex-1 min-[1041px]:overflow-y-auto min-[1041px]:overscroll-contain min-[1041px]:pr-1",
          !expanded && "min-[1041px]:hidden",
        )}
      >
        {raw.groups.map((group) => (
          <RailGroup key={group.id} context={context} group={group} />
        ))}
      </div>
    </aside>
  );
}
