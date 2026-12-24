import type { ReactElement } from "react";
import {
  cn,
  navLinkProps,
  SIDEBAR_CLASSES,
  type UiButtonProps,
  type UiComponentContext,
  type UiIconProps,
  type UiReactComponentProps,
  type UiSidebarProps,
} from "@madarch/contract-ui";
import { t } from "./messages.ts";
import {
  SETTINGS_SECTIONS,
  sectionHref,
  useSettingsSection,
  type SettingsSectionId,
  type SettingsSectionMeta,
} from "./sections.ts";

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
      {...navLinkProps("#", false, "sm", SIDEBAR_CLASSES.itemIdle, onNavigate)}
      data-testid="settings-back-to-space"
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
        {...navLinkProps(
          sectionHref(item.id),
          current,
          "sm",
          current ? SIDEBAR_CLASSES.itemActive : SIDEBAR_CLASSES.itemIdle,
          onNavigate,
        )}
        data-settings-nav={item.id}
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
    <div className={cn(SIDEBAR_CLASSES.root, "settings-sidebar")} data-testid="settings-sidebar">
      <div className={SIDEBAR_CLASSES.top} data-section="top">
        <BackToWorkspaceLink context={context} onNavigate={raw.onNavigate} />
      </div>
      <div className={cn(SIDEBAR_CLASSES.scroll, "gap-4 pt-2")} data-section="groups">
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
