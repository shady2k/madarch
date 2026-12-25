import type { ReactElement } from "react";
import type {
  UiComponentContext,
  UiNavigationHeadingProps,
  UiNavigationProps,
  UiProjectNavigationProps,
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

function SettingsNavigationLink({
  context,
  ...props
}: UiNavigationProps & {
  readonly context: UiComponentContext;
  readonly "data-settings-nav"?: string;
}): ReactElement {
  const Navigation = context.component<UiNavigationProps>("ui.navigation");
  return <Navigation {...props} />;
}

function BackToWorkspaceLink({
  context,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly onNavigate: (() => void) | undefined;
}): ReactElement {
  return (
    <SettingsNavigationLink
      context={context}
      href="#"
      text={t("back-to-workspace")}
      icon="arrow-left"
      iconTone="muted"
      size="sm"
      className="my-px"
      data-testid="settings-back-to-space"
      {...(onNavigate !== undefined ? { onNavigate } : {})}
    />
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
  return (
    <li>
      <SettingsNavigationLink
        context={context}
        href={sectionHref(item.id)}
        text={item.label()}
        active={current}
        size="sm"
        className="my-px"
        icon={item.icon}
        iconTone="muted"
        data-settings-nav={item.id}
        {...(onNavigate !== undefined ? { onNavigate } : {})}
      />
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
  const Heading = context.component<UiNavigationHeadingProps>("ui.navigation-heading");
  return (
    <section className="flex flex-col gap-0.5" data-settings-group={groupId}>
      <Heading label={title} level={2} />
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

function settingsGroups(
  context: UiComponentContext,
  active: SettingsSectionId,
  adminAllowed: boolean,
  onNavigate: (() => void) | undefined,
): ReactElement {
  const personal = SETTINGS_SECTIONS.filter((section) => section.group === "personal");
  const admin = SETTINGS_SECTIONS.filter((section) => section.group === "admin");
  return (
    <>
      <SidebarSectionGroup
        context={context}
        groupId="personal"
        title={t("tab-personal")}
        items={personal}
        active={active}
        onNavigate={onNavigate}
      />
      {adminAllowed ? (
        <SidebarSectionGroup
          context={context}
          groupId="admin"
          title={t("tab-admin")}
          items={admin}
          active={active}
          onNavigate={onNavigate}
        />
      ) : null}
    </>
  );
}

export default function SettingsSidebar({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const { active, adminAllowed } = useSettingsSection(context.operations);
  const ProjectNavigation = context.component<UiProjectNavigationProps>("ui.project-navigation");
  const top = <BackToWorkspaceLink context={context} onNavigate={raw.onNavigate} />;
  const groups = settingsGroups(context, active, adminAllowed, raw.onNavigate);
  const navProps: UiProjectNavigationProps = {
    className: "settings-sidebar",
    "data-testid": "settings-sidebar",
    top,
    children: groups,
    scrollClassName: "gap-4 pt-2",
  };
  return <ProjectNavigation {...navProps} />;
}
