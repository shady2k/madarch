import { useCallback, useEffect, useState, type ReactElement } from "react";
import type {
  UiButtonProps,
  UiComponentContext,
  UiIconProps,
  UiPageHeaderProps,
  UiReactComponentProps,
} from "@madarch/contract-ui";
import { NavigationSection } from "./admin-navigation.tsx";
import { CatalogsSection, EntityPluginsSection } from "./admin-plugins.tsx";
import { WorkspaceSection } from "./admin-space.tsx";
import { t } from "./messages.ts";
import { loadSettingsData, type SettingsData } from "./model.ts";
import { PairingForm } from "./pairing.tsx";
import { PersonalSettings } from "./personal.tsx";
import {
  SETTINGS_SECTIONS,
  isAdminSection,
  sectionHref,
  useSettingsSection,
  type SettingsSectionId,
  type SettingsSectionMeta,
} from "./sections.ts";

function useSettingsData(context: UiComponentContext, revision: number, needed: boolean) {
  const [data, setData] = useState<SettingsData>();
  useEffect(() => {
    if (!needed) return;
    let active = true;
    void loadSettingsData(context).then((next) => {
      if (active && !context.signal.aborted) setData(next);
    });
    return () => {
      active = false;
    };
  }, [context, revision, needed]);
  return data;
}

function MobileSectionGroup({
  context,
  title,
  items,
  groupId,
}: {
  readonly context: UiComponentContext;
  readonly title: string;
  readonly items: readonly SettingsSectionMeta[];
  readonly groupId: string;
}): ReactElement {
  const Card = context.component("ui.card");
  const Icon = context.component<UiIconProps>("ui.icon");
  const rows = items.map((item) => ({
    key: item.id,
    content: (
      <a
        href={sectionHref(item.id)}
        data-settings-card={item.id}
        className="flex min-h-12 items-center gap-3 px-3.5 py-3 text-ink no-underline hover:bg-[var(--surface-hover)]"
      >
        <Icon name={item.icon} size={18} className="shrink-0 text-muted" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-ink">{item.label()}</span>
          <span className="block truncate text-small text-secondary">{item.description()}</span>
        </span>
        <Icon name="chevron-right" size={16} className="shrink-0 text-muted" />
      </a>
    ),
  }));
  return (
    <div className="flex flex-col gap-2" data-settings-mobile-group={groupId}>
      <h2 className="m-0 px-1 text-micro font-semibold uppercase tracking-[0.04em] text-muted">{title}</h2>
      <Card rows={rows} className="overflow-hidden [&>div]:p-0" />
    </div>
  );
}

function MobileSectionList({
  context,
  adminAllowed,
}: {
  readonly context: UiComponentContext;
  readonly adminAllowed: boolean;
}): ReactElement {
  const personal = SETTINGS_SECTIONS.filter((s) => s.group === "personal");
  const admin = SETTINGS_SECTIONS.filter((s) => s.group === "admin");
  return (
    <nav aria-label={t("tabs-label")} className="flex flex-col gap-5 md:hidden" data-testid="settings-mobile-list">
      <MobileSectionGroup context={context} groupId="personal" title={t("tab-personal")} items={personal} />
      {adminAllowed ? (
        <MobileSectionGroup context={context} groupId="admin" title={t("tab-admin")} items={admin} />
      ) : null}
    </nav>
  );
}

function MobileBackButton({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  const Icon = context.component<UiIconProps>("ui.icon");
  return (
    <div className="mb-3 md:hidden">
      <Button
        variant="ghost"
        size="sm"
        href="#settings"
        className="-ml-2 text-secondary hover:text-ink"
        data-testid="settings-mobile-back"
      >
        <Icon name="arrow-left" size={16} />
        <span>{t("back")}</span>
      </Button>
    </div>
  );
}

function renderSection(
  section: SettingsSectionId,
  context: UiComponentContext,
  data: SettingsData | undefined,
  onSaved: () => void,
): ReactElement {
  if (section === "interface") return <PersonalSettings context={context} />;
  if (section === "navigation") return <NavigationSection context={context} />;
  if (section === "pairing") return <PairingForm context={context} />;
  const Skeleton = context.component("ui.skeleton");
  if (!data) return <Skeleton label={t("loading")} />;
  if (section === "plugins") return <EntityPluginsSection context={context} plugins={data.plugins} />;
  if (section === "catalogs") return <CatalogsSection context={context} sources={data.sources} />;
  return (
    <div className="flex min-w-0 flex-col gap-0">
      <WorkspaceSection context={context} workspace={data.workspace} template={data.template} onSaved={onSaved} />
    </div>
  );
}

export default function SettingsView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const { explicit, active, adminAllowed } = useSettingsSection(context.operations);
  const [revision, setRevision] = useState(0);
  const needsData = isAdminSection(active) && active !== "navigation" && active !== "pairing";
  const data = useSettingsData(context, revision, needsData);
  const onSaved = useCallback(() => {
    setRevision((n) => n + 1);
    context.reload?.();
  }, [context]);
  const showMobileList = explicit === undefined;
  return (
    <article className="pref-page min-w-0" data-settings-section={active}>
      {!showMobileList ? <MobileBackButton context={context} /> : null}
      <PageHeader title={t("title")} className={showMobileList ? "mb-4" : "mb-4 hidden md:block"} />
      {showMobileList ? <MobileSectionList context={context} adminAllowed={adminAllowed} /> : null}
      <div
        role="tabpanel"
        className={showMobileList ? "hidden min-w-0 md:block" : "min-w-0"}
        data-testid="settings-section-panel"
      >
        {renderSection(active, context, data, onSaved)}
      </div>
    </article>
  );
}
