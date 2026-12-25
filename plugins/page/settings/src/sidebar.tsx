import type { ReactElement } from "react";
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

function LegacySettingsNavigationLink({
  context,
  props,
}: {
  readonly context: UiComponentContext;
  readonly props: UiNavigationProps;
}): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const {
    label,
    text,
    children,
    icon,
    iconTone,
    href,
    active,
    current,
    empty: _empty,
    depth: _depth,
    count: _count,
    total: _total,
    countVariant: _countVariant,
    facet: _facet,
    pending: _pending,
    trailing: _trailing,
    size,
    variant: _variant,
    target: _target,
    rel: _rel,
    disabled: _disabled,
    disabledReason: _disabledReason,
    fit: _fit,
    onNavigate,
    onClick: _onClick,
    onAuxClick: _onAuxClick,
    onMouseEnter: _onMouseEnter,
    onMouseLeave: _onMouseLeave,
    onFocus: _onFocus,
    onBlur: _onBlur,
    onKeyDown: _onKeyDown,
    "aria-current": ariaCurrent,
    className,
    ...rest
  } = props;
  void [
    _empty,
    _depth,
    _count,
    _total,
    _countVariant,
    _facet,
    _pending,
    _trailing,
    _variant,
    _target,
    _rel,
    _disabled,
    _disabledReason,
    _fit,
    _onClick,
    _onAuxClick,
    _onMouseEnter,
    _onMouseLeave,
    _onFocus,
    _onBlur,
    _onKeyDown,
  ];
  const isActive = Boolean(
    active ?? current ?? (ariaCurrent !== undefined && ariaCurrent !== false && ariaCurrent !== "false"),
  );
  const link = navLinkProps(
    href ?? "#",
    isActive,
    size ?? "sm",
    isActive ? SIDEBAR_CLASSES.itemActive : SIDEBAR_CLASSES.itemIdle,
    onNavigate,
  );
  const buttonProps = {
    ...link,
    ...(rest as Record<string, unknown>),
    variant: "nav",
    className: cn(link.className, className),
    ...(icon !== undefined ? { icon } : {}),
    ...(iconTone !== undefined ? { iconTone } : {}),
    ...(isActive ? { "aria-current": "page" as const } : {}),
  } as UiButtonProps;
  return <Button {...buttonProps}>{(text ?? label ?? children ?? "") as ReactElement}</Button>;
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

export default function SettingsSidebar({ context, props }: UiReactComponentProps<UiSidebarProps>): ReactElement {
  const raw = (props ?? context.props ?? {}) as UiSidebarProps;
  const { active, adminAllowed } = useSettingsSection(context.operations);
  const personal = SETTINGS_SECTIONS.filter((s) => s.group === "personal");
  const admin = SETTINGS_SECTIONS.filter((s) => s.group === "admin");
  const ProjectNavigation = context.component<UiProjectNavigationProps>("ui.project-navigation");
  const top = <BackToWorkspaceLink context={context} onNavigate={raw.onNavigate} />;
  const groups = (
    <>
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
    </>
  );
  const legacy = (
    <div className={cn(SIDEBAR_CLASSES.root, "settings-sidebar")} data-testid="settings-sidebar">
      <div className={SIDEBAR_CLASSES.top} data-section="top">
        {top}
      </div>
      <div className={cn(SIDEBAR_CLASSES.scroll, "gap-4 pt-2")} data-section="groups">
        {groups}
      </div>
    </div>
  );
  const navProps = {
    className: "settings-sidebar",
    "data-testid": "settings-sidebar",
    top,
    children: groups,
    scrollClassName: "gap-4 pt-2",
    fallback: () => legacy,
  } as UiProjectNavigationProps;
  return <ProjectNavigation {...navProps} />;
}
