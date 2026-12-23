import type { ReactElement } from "react";
import {
  navigationViewKey,
  resolveNavigationPages,
  resolveNavigationViews,
  type UiButtonProps,
  type UiIconProps,
  type UiReactComponentProps,
  type UiWorkspaceNavigationPageOption,
  type UiWorkspaceNavigationViewOption,
  type WorkspaceNavigation,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
type Context = UiReactComponentProps["context"];
interface PreviewProps {
  readonly context: Context;
  readonly value: WorkspaceNavigation;
  readonly pages: readonly UiWorkspaceNavigationPageOption[];
  readonly views: readonly UiWorkspaceNavigationViewOption[];
  readonly pinnedViews: readonly UiWorkspaceNavigationViewOption[];
  readonly counts?: ReadonlyMap<string, number>;
}

interface PreviewView {
  readonly key: string;
  readonly option: UiWorkspaceNavigationViewOption;
  readonly pinned: boolean;
}

function MenuButton({
  context,
  label,
  icon,
  active,
  pinned,
}: {
  readonly context: Context;
  readonly label: string;
  readonly icon: string;
  readonly active: boolean;
  readonly pinned: boolean;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button
      variant="nav"
      size="sm"
      tabIndex={-1}
      {...(active ? { "aria-current": "page" } : {})}
      className="w-full min-w-0 justify-start"
    >
      <span className="flex min-w-0 flex-1 items-center gap-2">
        <Icon name={icon} size={16} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate text-left">{label}</span>
        {pinned ? <Icon name="pin" size={13} label={t("preview-pinned")} className="shrink-0 text-muted" /> : null}
      </span>
    </Button>
  );
}

function MenuGroup({
  context,
  pages,
  views,
  activeKey,
}: {
  readonly context: Context;
  readonly pages: readonly UiWorkspaceNavigationPageOption[];
  readonly views: readonly PreviewView[];
  readonly activeKey: string;
}): ReactElement {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      {pages.map((page) => (
        <MenuButton
          key={page.id}
          context={context}
          label={page.label}
          icon={page.icon ?? "file-text"}
          active={activeKey === `page:${page.id}`}
          pinned={false}
        />
      ))}
      {views.map((entry) => (
        <MenuButton
          key={entry.key}
          context={context}
          label={entry.option.label}
          icon="layout-grid"
          active={activeKey === `view:${entry.key}`}
          pinned={entry.pinned}
        />
      ))}
    </div>
  );
}

function PreviewMenu({ context, value, pages, views, pinnedViews, counts }: PreviewProps): ReactElement {
  const ordered = resolveNavigationPages(pages, context.operations, value);
  const top = ordered.filter((page) => (page.section ?? "top") !== "bottom");
  const bottom = ordered.filter((page) => page.section === "bottom");
  const pinnedKeys = new Set(pinnedViews.map(navigationViewKey));
  const resolved = resolveNavigationViews(views, {
    navigation: value,
    pins: pinnedKeys,
    ...(counts ? { counts } : {}),
  });
  const menuViews = resolved.map((option): PreviewView => {
    const key = navigationViewKey(option);
    return { key, option, pinned: pinnedKeys.has(key) };
  });
  if (top.length + bottom.length + menuViews.length === 0) {
    return <p className="m-0 text-small text-muted">{t("preview-empty")}</p>;
  }
  const activeKey = top[0]
    ? `page:${top[0].id}`
    : menuViews[0]
      ? `view:${menuViews[0].key}`
      : bottom[0]
        ? `page:${bottom[0].id}`
        : "";
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <MenuGroup context={context} pages={top} views={menuViews} activeKey={activeKey} />
      {bottom.length > 0 ? <MenuGroup context={context} pages={bottom} views={[]} activeKey={activeKey} /> : null}
    </div>
  );
}

function PreviewBars(): ReactElement {
  return (
    <div aria-hidden="true" className="flex min-h-[164px] min-w-0 flex-col gap-2">
      <div className="h-4 w-2/5 rounded-[var(--radius-row)] bg-[var(--surface-active)]" />
      <div className="h-12 w-full rounded-[var(--radius-row)] bg-[var(--surface-active)]" />
      <div className="h-3 w-3/5 rounded-[var(--radius-row)] bg-[var(--surface-active)]" />
    </div>
  );
}

function DesktopFrame({ context, value, pages, views, pinnedViews, counts }: PreviewProps): ReactElement {
  const Card = context.component("ui.card");
  const menu = { context, value, pages, views, pinnedViews, ...(counts ? { counts } : {}) };
  return (
    <div className="min-w-0" data-testid="workspace-navigation-desktop">
      <p className="m-0 mb-2 text-small font-medium text-secondary">{t("preview-desktop")}</p>
      <Card
        variant="soft"
        content={
          <div className="grid min-w-0 grid-cols-[minmax(96px,38%)_minmax(0,1fr)] gap-3">
            <div className="flex min-w-0 flex-col gap-1.5">
              <p className="m-0 text-small font-medium text-ink">{t("preview-menu")}</p>
              <PreviewMenu {...menu} />
            </div>
            <div className="rounded-[var(--radius-row)] bg-[var(--surface-card)] p-3">
              <PreviewBars />
            </div>
          </div>
        }
      />
    </div>
  );
}

function PhoneFrame({ context, value, pages, views, pinnedViews, counts }: PreviewProps): ReactElement {
  const Icon = context.component<UiIconProps>("ui.icon");
  const menu = { context, value, pages, views, pinnedViews, ...(counts ? { counts } : {}) };
  return (
    <div className="mx-auto w-full max-w-[196px]" data-testid="workspace-navigation-phone">
      <p className="m-0 mb-2 text-small font-medium text-secondary">{t("preview-phone")}</p>
      <div className="flex min-w-0 flex-col gap-2 rounded-[var(--radius-card)] bg-[var(--surface-card)] p-2.5">
        <div className="flex min-w-0 items-center gap-2 border-b border-line pb-2">
          <Icon name="menu" size={16} className="shrink-0 text-muted" />
          <span className="min-w-0 truncate text-small font-medium text-ink">{t("preview-menu")}</span>
        </div>
        <PreviewMenu {...menu} />
      </div>
    </div>
  );
}

export function WorkspaceNavigationPreview(props: PreviewProps): ReactElement {
  const Card = props.context.component("ui.card");
  return (
    <div data-testid="workspace-navigation-preview" className="min-w-0">
      <Card
        title={t("preview-title")}
        description={t("preview-description")}
        content={
          <div className="flex min-w-0 flex-col gap-4">
            <DesktopFrame {...props} />
            <PhoneFrame {...props} />
          </div>
        }
      />
    </div>
  );
}
