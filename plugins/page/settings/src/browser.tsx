import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";
import {
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiReactComponentProps,
} from "@madarch/contract-ui";
import { WorkspaceNavigationSection } from "./admin-navigation.tsx";
import { PluginsSection } from "./admin-plugins.tsx";
import { WorkspaceSection } from "./admin-space.tsx";
import { CatalogsAside } from "./catalogs-aside.tsx";
import { t } from "./messages.ts";
import {
  loadCatalogSources,
  loadNavigationCounts,
  loadSpaceData,
  type CatalogSourcesResult,
  type SpaceData,
} from "./model.ts";
import { PairingForm } from "./pairing.tsx";
import { PersonalSettings } from "./personal.tsx";
import { readWorkspacePlugins, type PluginEntry } from "./plugin-model.ts";
import {
  sectionHref,
  SETTINGS_SECTIONS,
  useSettingsSection,
  type SettingsSectionId,
  type SettingsSectionMeta,
} from "./sections.ts";

interface SettingsSliceCache {
  revision: number;
  space?: SpaceData;
  spacePromise?: Promise<SpaceData>;
  counts?: ReadonlyMap<string, number>;
  countsPromise?: Promise<ReadonlyMap<string, number>>;
  catalogs?: CatalogSourcesResult;
  catalogsPromise?: Promise<CatalogSourcesResult>;
}

interface SettingsSlices {
  readonly space: SpaceData | undefined;
  readonly counts: ReadonlyMap<string, number> | undefined;
  readonly catalogs: CatalogSourcesResult | undefined;
  readonly plugins: readonly PluginEntry[] | null | undefined;
  readonly retryCatalogs: () => void;
}

function needSpace(section: SettingsSectionId): boolean {
  return section === "space" || section === "navigation";
}

function useSliceCache(revision: number): SettingsSliceCache {
  const ref = useRef<SettingsSliceCache>({ revision });
  if (ref.current.revision !== revision) ref.current = { revision };
  return ref.current;
}

function useCachedSpace(context: UiComponentContext, cache: SettingsSliceCache, active: boolean, revision: number) {
  const [space, setSpace] = useState<SpaceData>();
  useEffect(() => {
    if (!active) return;
    if (cache.space) {
      setSpace(cache.space);
      return;
    }
    let mounted = true;
    const promise = (cache.spacePromise ??= loadSpaceData(context).then((next) => {
      if (cache.spacePromise === promise) {
        delete cache.spacePromise;
        cache.space = next;
      }
      return next;
    }));
    void promise.then((next) => {
      if (mounted && !context.signal.aborted) setSpace(next);
    });
    return () => {
      mounted = false;
    };
  }, [active, cache, context, revision]);
  return space;
}

function useCachedCounts(context: UiComponentContext, cache: SettingsSliceCache, active: boolean, revision: number) {
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>();
  useEffect(() => {
    if (!active) return;
    if (cache.counts) {
      setCounts(cache.counts);
      return;
    }
    let mounted = true;
    const promise = (cache.countsPromise ??= loadNavigationCounts(context).then((next) => {
      if (cache.countsPromise === promise) {
        delete cache.countsPromise;
        cache.counts = next;
      }
      return next;
    }));
    void promise.then((next) => {
      if (mounted && !context.signal.aborted) setCounts(next);
    });
    return () => {
      mounted = false;
    };
  }, [active, cache, context, revision]);
  return counts;
}

function useCachedCatalogs(
  context: UiComponentContext,
  cache: SettingsSliceCache,
  active: boolean,
  revision: number,
  attempt: number,
) {
  const [catalogs, setCatalogs] = useState<CatalogSourcesResult>();
  useEffect(() => {
    if (!active) return;
    if (cache.catalogs?.ok) {
      setCatalogs(cache.catalogs);
      return;
    }
    let mounted = true;
    const promise = (cache.catalogsPromise ??= loadCatalogSources(context).then((next) => {
      if (cache.catalogsPromise === promise) {
        delete cache.catalogsPromise;
        if (next.ok) cache.catalogs = next;
      }
      return next;
    }));
    void promise.then((next) => {
      if (mounted && !context.signal.aborted) setCatalogs(next);
    });
    return () => {
      mounted = false;
    };
  }, [active, attempt, cache, context, revision]);
  return catalogs;
}

function usePluginsSlice(context: UiComponentContext, active: boolean, revision: number) {
  const [state, setState] = useState<{
    readonly context: UiComponentContext;
    readonly revision: number;
    readonly plugins: readonly PluginEntry[] | null;
  }>();
  const inFlightRef = useRef<{
    context: UiComponentContext;
    revision: number;
    promise: Promise<readonly PluginEntry[] | null>;
  }>(undefined);
  useEffect(() => {
    if (!active) return;
    if (state?.context === context && state.revision === revision) return;
    let mounted = true;
    const current = inFlightRef.current;
    const promise =
      current && current.context === context && current.revision === revision
        ? current.promise
        : (() => {
            const next = readWorkspacePlugins(context);
            inFlightRef.current = { context, revision, promise: next };
            return next;
          })();
    void promise.then((plugins) => {
      if (inFlightRef.current?.promise === promise) inFlightRef.current = undefined;
      if (mounted && !context.signal.aborted) setState({ context, revision, plugins });
    });
    return () => {
      mounted = false;
    };
  }, [active, context, revision, state]);
  return state?.context === context && state.revision === revision ? state.plugins : undefined;
}

function useSettingsSlices(context: UiComponentContext, section: SettingsSectionId, revision: number): SettingsSlices {
  const cache = useSliceCache(revision);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const space = useCachedSpace(context, cache, needSpace(section), revision);
  const counts = useCachedCounts(context, cache, section === "navigation", revision);
  const catalogs = useCachedCatalogs(context, cache, section === "catalogs", revision, catalogAttempt);
  const plugins = usePluginsSlice(context, section === "plugins", revision);
  const retryCatalogs = useCallback(() => {
    delete cache.catalogs;
    delete cache.catalogsPromise;
    setCatalogAttempt((n) => n + 1);
  }, [cache]);
  return { space, counts, catalogs, plugins, retryCatalogs };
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
    <section className="flex flex-col gap-2" data-settings-mobile-group={groupId}>
      <h2 className="m-0 px-0.5 text-micro font-semibold uppercase tracking-[0.04em] text-muted">{title}</h2>
      <Card
        variant="map"
        items={items.map((item) => ({
          id: item.id,
          icon: item.icon,
          label: item.label(),
          desc: item.description(),
          href: sectionHref(item.id),
        }))}
      />
    </section>
  );
}

function MobileSectionsIndex({
  context,
  adminAllowed,
}: {
  readonly context: UiComponentContext;
  readonly adminAllowed: boolean;
}): ReactElement {
  const personal = SETTINGS_SECTIONS.filter((s) => s.group === "personal");
  const admin = SETTINGS_SECTIONS.filter((s) => s.group === "admin");
  return (
    <div className="flex flex-col gap-5" data-testid="settings-mobile-index">
      <MobileSectionGroup context={context} groupId="personal" title={t("tab-personal")} items={personal} />
      {adminAllowed ? (
        <MobileSectionGroup context={context} groupId="admin" title={t("tab-admin")} items={admin} />
      ) : null}
    </div>
  );
}

function MobileBackLink({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="mb-3 min-[901px]:hidden">
      <Button
        href="#settings"
        variant="ghost"
        size="sm"
        icon="arrow-left"
        iconTone="muted"
        className="w-fit gap-1.5 px-1.5"
        data-testid="settings-mobile-back"
      >
        {t("back")}
      </Button>
    </div>
  );
}

function SpaceSectionView({
  context,
  space,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly space: SpaceData | undefined;
  readonly onSaved: () => void;
}): ReactElement {
  const Skeleton = context.component("ui.skeleton");
  if (!space) return <Skeleton label={t("loading")} />;
  return <WorkspaceSection context={context} workspace={space.workspace} template={space.template} onSaved={onSaved} />;
}

function NavigationSectionView({
  context,
  slices,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly slices: SettingsSlices;
  readonly onSaved: () => void;
}): ReactElement {
  const Skeleton = context.component("ui.skeleton");
  if (!slices.space || !slices.counts) return <Skeleton label={t("loading")} />;
  return (
    <WorkspaceNavigationSection
      context={context}
      workspaceId={slices.space.workspace?.id ?? ""}
      counts={slices.counts}
      onSaved={onSaved}
    />
  );
}

function PluginsOrCatalogsView({
  context,
  section,
  slices,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly section: "plugins" | "catalogs";
  readonly slices: SettingsSlices;
  readonly onSaved: () => void;
}): ReactElement {
  const Skeleton = context.component("ui.skeleton");
  if (section === "plugins") {
    if (slices.plugins === undefined) return <Skeleton label={t("loading")} />;
    return (
      <PluginsSection
        key={context.navigation?.workspaceId}
        context={context}
        plugins={slices.plugins}
        onSaved={onSaved}
      />
    );
  }
  if (!slices.catalogs) return <Skeleton label={t("loading")} />;
  return (
    <CatalogsAside
      context={context}
      sources={slices.catalogs.sources}
      failed={!slices.catalogs.ok}
      onRetry={slices.retryCatalogs}
    />
  );
}

function SectionContent({
  context,
  section,
  slices,
  onSaved,
}: {
  readonly context: UiComponentContext;
  readonly section: SettingsSectionId;
  readonly slices: SettingsSlices;
  readonly onSaved: () => void;
}): ReactElement {
  if (section === "interface") return <PersonalSettings context={context} />;
  if (section === "pairing") return <PairingForm context={context} />;
  if (section === "space") return <SpaceSectionView context={context} space={slices.space} onSaved={onSaved} />;
  if (section === "navigation") return <NavigationSectionView context={context} slices={slices} onSaved={onSaved} />;
  return <PluginsOrCatalogsView context={context} section={section} slices={slices} onSaved={onSaved} />;
}

export default function SettingsView({ context }: UiReactComponentProps): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const headingId = useId();
  const { explicit, active, adminAllowed } = useSettingsSection(context.operations);
  const [revision, setRevision] = useState(0);
  const slices = useSettingsSlices(context, active, revision);
  const onSaved = useCallback(() => {
    setRevision((n) => n + 1);
    context.reload?.();
  }, [context]);
  const sectionBody = (
    <section aria-labelledby={headingId} data-settings-section={active} className="pref-wrap min-w-0">
      <SectionContent context={context} section={active} slices={slices} onSaved={onSaved} />
    </section>
  );
  return (
    <article className="pref-page min-w-0">
      <div className="mb-3" id={headingId}>
        <PageHeader title={t("title")} />
      </div>
      {explicit ? (
        <>
          <MobileBackLink context={context} />
          {sectionBody}
        </>
      ) : (
        <>
          <div className="min-[901px]:hidden">
            <MobileSectionsIndex context={context} adminAllowed={adminAllowed} />
          </div>
          <div className="hidden min-[901px]:block">{sectionBody}</div>
        </>
      )}
    </article>
  );
}
