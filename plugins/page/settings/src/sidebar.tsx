import type { ReactElement, ReactNode } from "react";
import {
  cn,
  navLinkProps,
  SIDEBAR_CLASSES,
  type UiButtonProps,
  type UiComponentContext,
  type UiNavigationHeadingProps,
  type UiNavigationProps,
  type UiProjectNavigationProps,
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

function settingsRest(props: UiNavigationProps & { readonly "data-settings-nav"?: string }): Record<string, unknown> {
  return {
    ...(props["data-testid"] !== undefined ? { "data-testid": props["data-testid"] } : {}),
    ...(props["data-settings-nav"] !== undefined ? { "data-settings-nav": props["data-settings-nav"] } : {}),
  };
}

function isAriaCurrent(value: UiNavigationProps["aria-current"]): boolean {
  return value !== undefined && value !== false && value !== "false";
}

function settingsActive(props: UiNavigationProps): boolean {
  return props.active ?? props.current ?? isAriaCurrent(props["aria-current"]);
}

function settingsStateClass(depth: number, active: boolean): string {
  if (depth > 0) return active ? SIDEBAR_CLASSES.itemActive : SIDEBAR_CLASSES.itemIdle;
  return active ? SIDEBAR_CLASSES.linkActive : SIDEBAR_CLASSES.linkIdle;
}

function settingsClass(props: UiNavigationProps, active: boolean): string {
  const depth = props.depth ?? 0;
  return cn(
    settingsStateClass(depth, active),
    depth === 1 && "pl-[30px]",
    depth === 2 && "pl-[42px]",
    props.empty && !active && "text-muted",
    props.className,
  );
}

function settingsLinkProps(props: UiNavigationProps, active: boolean): UiButtonProps {
  const link = navLinkProps(
    props.href ?? "#",
    active,
    props.size ?? "sm",
    settingsClass(props, active),
    props.onNavigate,
  );
  return {
    ...link,
    ...settingsRest(props),
    ...(props.icon !== undefined ? { icon: props.icon } : {}),
    ...(props.iconTone !== undefined ? { iconTone: props.iconTone } : {}),
    ...(active ? { "aria-current": "page" as const } : {}),
  } as UiButtonProps;
}

function settingsChildren(props: UiNavigationProps): ReactNode {
  return (props.text ?? props.label ?? props.children ?? "") as ReactNode;
}

function LegacySettingsNavigationLink({
  context,
  props,
}: {
  readonly context: UiComponentContext;
  readonly props: UiNavigationProps;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return <Button {...settingsLinkProps(props, settingsActive(props))}>{settingsChildren(props)}</Button>;
}

function SettingsNavigationLink({
  context,
  ...props
}: UiNavigationProps & { readonly context: UiComponentContext }): ReactElement {
  const Navigation = context.component<UiNavigationProps>("ui.navigation");
  const navProps = {
    ...props,
    fallback: () => <LegacySettingsNavigationLink context={context} props={props} />,
  } as UiNavigationProps;
  return <Navigation {...navProps} />;
}

function BackToWorkspaceLink({
  context,
  onNavigate,
}: {
  readonly context: UiComponentContext;
  readonly onNavigate: (() => void) | undefined;
}): ReactElement {
  const extra = { "data-testid": "settings-back-to-space" } as Record<string, unknown>;
  return (
    <SettingsNavigationLink
      context={context}
      href="#"
      text={t("back-to-workspace")}
      icon="arrow-left"
      iconTone="muted"
      size="sm"
      className="my-px"
      {...(extra as Partial<UiNavigationProps>)}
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
  const extra = { "data-settings-nav": item.id } as Record<string, unknown>;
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
        {...(extra as Partial<UiNavigationProps>)}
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
  const headingProps = {
    label: title,
    level: 2,
    fallback: () => (
      <p className="m-0 px-2.5 pb-1 text-badge font-semibold uppercase tracking-[0.04em] text-muted">{title}</p>
    ),
  } as UiNavigationHeadingProps;
  return (
    <section className="flex flex-col gap-0.5" data-settings-group={groupId}>
      <Heading {...headingProps} />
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

function SettingsLegacy({ top, groups }: { readonly top: ReactNode; readonly groups: ReactNode }): ReactElement {
  return (
    <div className={cn(SIDEBAR_CLASSES.root, "settings-sidebar")} data-testid="settings-sidebar">
      <div className={SIDEBAR_CLASSES.top} data-section="top">
        {top}
      </div>
      <div className={cn(SIDEBAR_CLASSES.scroll, "gap-4 pt-2")} data-section="groups">
        {groups}
      </div>
    </div>
  );
}

export default function SettingsSidebar({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const { active, adminAllowed } = useSettingsSection(context.operations);
  const ProjectNavigation = context.component<UiProjectNavigationProps>("ui.project-navigation");
  const top = <BackToWorkspaceLink context={context} onNavigate={raw.onNavigate} />;
  const groups = settingsGroups(context, active, adminAllowed, raw.onNavigate);
  const navProps = {
    className: "settings-sidebar",
    "data-testid": "settings-sidebar",
    top,
    children: groups,
    scrollClassName: "gap-4 pt-2",
    fallback: () => <SettingsLegacy top={top} groups={groups} />,
  } as UiProjectNavigationProps;
  return <ProjectNavigation {...navProps} />;
}
