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
import { loadMarketplaceData, loadSpaceData, type MarketplaceData, type SpaceData } from "./model.ts";
import { PairingForm } from "./pairing.tsx";
import { PersonalSettings } from "./personal.tsx";
import {
  SETTINGS_SECTIONS,
  sectionHref,
  useSettingsSection,
  type SettingsSectionId,
  type SettingsSectionMeta,
} from "./sections.ts";

type SettingsSlice = "space" | "marketplace";

interface SettingsCache {
  readonly revision: number;
  readonly space?: SpaceData;
  readonly marketplace?: MarketplaceData;
}

function sliceForSection(section: SettingsSectionId): SettingsSlice | undefined {
  if (section === "space") return "space";
  if (section === "plugins" || section === "catalogs") return "marketplace";
  return undefined;
}

function useSettingsCache(context: UiComponentContext, section: SettingsSectionId, revision: number): SettingsCache {
  const [cache, setCache] = useState<SettingsCache>({ revision });
  const slice = sliceForSection(section);
  const current = cache.revision === revision ? cache : { revision };
  const hasSlice = slice !== undefined && current[slice] !== undefined;
  useEffect(() => {
    if (!slice || hasSlice) return;
    let active = true;
    const load =
      slice === "space"
        ? loadSpaceData(context).then((space) => ({ space }))
        : loadMarketplaceData(context).then((marketplace) => ({ marketplace }));
    void load.then((patch) => {
      if (!active || context.signal.aborted) return;
      setCache((prev) => ({ ...(prev.revision === revision ? prev : { revision }), ...patch }));
    });
    return () => {
      active = false;
    };
  }, [context, slice, hasSlice, revision]);
  return current;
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
  return (
    <div className="flex flex-col gap-2" data-settings-mobile-group={groupId}>
      <h2 className="m-0 px-1 text-micro font-semibold uppercase tracking-[0.04em] text-muted">{title}</h2>
      <Card
        variant="map"
        items={items.map((item) => ({
          label: item.label(),
          description: item.description(),
          href: sectionHref(item.id),
          icon: item.icon,
        }))}
      />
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

function renderMarketplaceSection(
  section: "plugins" | "catalogs",
  context: UiComponentContext,
  data: MarketplaceData | undefined,
): ReactElement {
  if (!data) {
    const Skeleton = context.component("ui.skeleton");
    return <Skeleton label={t("loading")} />;
  }
  if (section === "plugins") return <EntityPluginsSection context={context} plugins={data.plugins} />;
  return <CatalogsSection context={context} sources={data.sources} />;
}

function renderSection(
  section: SettingsSectionId,
  context: UiComponentContext,
  cache: SettingsCache,
  onSaved: () => void,
): ReactElement {
  if (section === "interface") return <PersonalSettings context={context} />;
  if (section === "navigation") return <NavigationSection context={context} />;
  if (section === "pairing") return <PairingForm context={context} />;
  if (section === "plugins" || section === "catalogs") {
    return renderMarketplaceSection(section, context, cache.marketplace);
  }
  const Skeleton = context.component("ui.skeleton");
  if (!cache.space) return <Skeleton label={t("loading")} />;
  return (
    <div className="flex min-w-0 flex-col gap-0">
      <WorkspaceSection
        context={context}
        workspace={cache.space.workspace}
        template={cache.space.template}
        onSaved={onSaved}
      />
    </div>
  );
}

export default function SettingsView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const { explicit, active, adminAllowed } = useSettingsSection(context.operations);
  const [revision, setRevision] = useState(0);
  const cache = useSettingsCache(context, active, revision);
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
        {renderSection(active, context, cache, onSaved)}
      </div>
    </article>
  );
}
