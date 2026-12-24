import type { ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiIconProps,
  UiReactComponentProps,
  UiSidebarProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  SETTINGS_SECTIONS,
  sectionHref,
  useSettingsSection,
  type SettingsSectionId,
  type SettingsSectionMeta,
} from "./sections.ts";

const NAV_ACTIVE = "nav-link nav-current my-px";
const NAV_IDLE = "nav-link my-px";
const TOP_CLASS = "nav-top-group flex shrink-0 flex-col gap-1 border-b border-line pb-2";
const SCROLL_CLASS =
  "nav-scroll-groups flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain pb-2 pt-2 [scrollbar-gutter:stable]";

function BackToWorkspaceLink({
  context,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly onNavigate: (() => void) | undefined;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <Button
      variant="nav"
      size="sm"
      href="#"
      className={NAV_IDLE}
      data-testid="settings-back-to-space"
      {...(onNavigate ? { onClick: onNavigate } : {})}
    >
      <Icon name="arrow-left" size={16} className="shrink-0 text-muted" />
      <span className="min-w-0 flex-1 truncate">{t("back-to-workspace")}</span>
    </Button>
  );
}

function SidebarSectionRow({
  context,
  item,
  current,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly item: SettingsSectionMeta;
  readonly current: boolean;
  readonly onNavigate: (() => void) | undefined;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <li>
      <Button
        variant="nav"
        size="sm"
        href={sectionHref(item.id)}
        className={current ? NAV_ACTIVE : NAV_IDLE}
        data-settings-nav={item.id}
        {...(current ? { "aria-current": "page" as const } : {})}
        {...(onNavigate ? { onClick: onNavigate } : {})}
      >
        <Icon name={item.icon} size={16} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1 truncate">{item.label()}</span>
      </Button>
    </li>
  );
}

function SidebarSectionGroup({
  context,
  title,
  items,
  active,
  groupId,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly items: readonly SettingsSectionMeta[];
  readonly active: SettingsSectionId;
  readonly groupId: string;
  readonly onNavigate: (() => void) | undefined;
}): ReactElement {
  return (
    <section className="flex flex-col gap-0.5" data-settings-group={groupId}>
      <h2 className="m-0 px-2.5 pb-1 text-micro font-semibold uppercase tracking-[0.04em] text-muted">{title}</h2>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {items.map((item) => (
          <SidebarSectionRow
            key={item.id}
            context={context}
            item={item}
            current={item.id === active}
            onNavigate={onNavigate}
          />
        ))}
      </ul>
    </section>
  );
}

export default function SettingsSidebar({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const { active, adminAllowed } = useSettingsSection(context.operations);
  const personal = SETTINGS_SECTIONS.filter((s) => s.group === "personal");
  const admin = SETTINGS_SECTIONS.filter((s) => s.group === "admin");
  return (
    <div
      className="ui-sidebar settings-sidebar flex h-full min-h-0 flex-col gap-1 overflow-hidden"
      data-testid="settings-sidebar"
    >
      <div className={TOP_CLASS} data-section="top">
        <BackToWorkspaceLink context={context} onNavigate={raw.onNavigate} />
      </div>
      <div className={SCROLL_CLASS} data-section="groups">
        <SidebarSectionGroup
          context={context}
          groupId="personal"
          title={t("tab-personal")}
          items={personal}
          active={active}
          onNavigate={raw.onNavigate}
        />
        {adminAllowed ? (
          <SidebarSectionGroup
            context={context}
            groupId="admin"
            title={t("tab-admin")}
            items={admin}
            active={active}
            onNavigate={raw.onNavigate}
          />
        ) : null}
      </div>
    </div>
  );
}
