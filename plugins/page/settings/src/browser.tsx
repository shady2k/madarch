import { AiAgentSection } from "./ai-agent.tsx";
import { useCallback, useEffect, useId, useRef, useState, type ReactElement } from "react";
import {
  hashHref,
  type UiButtonProps,
  type UiComponentContext,
  type UiPageHeaderProps,
  type UiPageLoadingProps,
  type UiReactComponentProps,
  type UiWorkspaceSettingsProps,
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
import { sectionHref, SETTINGS_SECTIONS, useSettingsSection, type SettingsSectionId } from "./sections.ts";

interface InFlightEntry<T> {
  readonly signal: AbortSignal;
  readonly promise: Promise<T>;
}

interface SettingsSliceCache {
  revision: number;
  space?: SpaceData;
  spacePromise?: InFlightEntry<SpaceData>;
  counts?: ReadonlyMap<string, number>;
  countsPromise?: InFlightEntry<ReadonlyMap<string, number>>;
  catalogs?: CatalogSourcesResult;
  catalogsPromise?: InFlightEntry<CatalogSourcesResult>;
}

interface SettingsSlices {
  readonly space: SpaceData | undefined;
  readonly counts: ReadonlyMap<string, number> | undefined;
  readonly catalogs: CatalogSourcesResult | undefined;
  readonly plugins: readonly PluginEntry[] | null | undefined;
  readonly setPlugins: (next: readonly PluginEntry[] | null) => void;
  readonly retryCatalogs: () => void;
  readonly invalidateCaches: () => void;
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
    const current = cache.spacePromise;
    const entry =
      current && !current.signal.aborted
        ? current
        : (() => {
            const promise = loadSpaceData(context).then((next) => {
              if (cache.spacePromise?.promise === promise) {
                delete cache.spacePromise;
                if (!context.signal.aborted) cache.space = next;
              }
              return next;
            });
            const nextEntry: InFlightEntry<SpaceData> = { signal: context.signal, promise };
            cache.spacePromise = nextEntry;
            return nextEntry;
          })();
    void entry.promise.then((next) => {
      if (mounted && !context.signal.aborted && !entry.signal.aborted) setSpace(next);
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
    const current = cache.countsPromise;
    const entry =
      current && !current.signal.aborted
        ? current
        : (() => {
            const promise = loadNavigationCounts(context).then((next) => {
              if (cache.countsPromise?.promise === promise) {
                delete cache.countsPromise;
                if (!context.signal.aborted) cache.counts = next;
              }
              return next;
            });
            const nextEntry: InFlightEntry<ReadonlyMap<string, number>> = { signal: context.signal, promise };
            cache.countsPromise = nextEntry;
            return nextEntry;
          })();
    void entry.promise.then((next) => {
      if (mounted && !context.signal.aborted && !entry.signal.aborted) setCounts(next);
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
    const current = cache.catalogsPromise;
    const entry =
      current && !current.signal.aborted
        ? current
        : (() => {
            const promise = loadCatalogSources(context).then((next) => {
              if (cache.catalogsPromise?.promise === promise) {
                delete cache.catalogsPromise;
                if (next.ok && !context.signal.aborted) cache.catalogs = next;
              }
              return next;
            });
            const nextEntry: InFlightEntry<CatalogSourcesResult> = { signal: context.signal, promise };
            cache.catalogsPromise = nextEntry;
            return nextEntry;
          })();
    void entry.promise.then((next) => {
      if (mounted && !context.signal.aborted && !entry.signal.aborted) setCatalogs(next);
    });
    return () => {
      mounted = false;
    };
  }, [active, attempt, cache, context, revision]);
  return catalogs;
}

interface PluginsInFlight {
  context: UiComponentContext;
  workspaceId: string | undefined;
  promise: Promise<readonly PluginEntry[] | null>;
}

function sameWorkspace(a: string | undefined, b: string | undefined): boolean {
  return a === b || a === undefined || b === undefined;
}

function resolvePluginsPromise(
  ref: { current: PluginsInFlight | undefined },
  context: UiComponentContext,
  workspaceId: string | undefined,
): Promise<readonly PluginEntry[] | null> {
  const current = ref.current;
  if (
    current &&
    current.context === context &&
    sameWorkspace(current.workspaceId, workspaceId) &&
    !current.context.signal.aborted
  ) {
    return current.promise;
  }
  const next = readWorkspacePlugins(context);
  ref.current = { context, workspaceId, promise: next };
  return next;
}

interface PluginsSliceState {
  readonly context: UiComponentContext;
  readonly workspaceId: string | undefined;
  readonly plugins: readonly PluginEntry[] | null;
}

function pinWorkspace(
  state: PluginsSliceState | undefined,
  context: UiComponentContext,
  workspaceId: string | undefined,
): boolean {
  return state?.context === context && state.workspaceId === undefined && workspaceId !== undefined;
}

function usePluginsSlice(context: UiComponentContext, active: boolean) {
  const workspaceId = context.navigation?.workspaceId;
  const [state, setState] = useState<PluginsSliceState>();
  const inFlightRef = useRef<PluginsInFlight>(undefined);
  useEffect(() => {
    if (!active) return;
    if (pinWorkspace(state, context, workspaceId)) {
      setState((prev) => (pinWorkspace(prev, context, workspaceId) && prev ? { ...prev, workspaceId } : prev));
      return;
    }
    if (state?.context === context && sameWorkspace(state.workspaceId, workspaceId)) return;
    let mounted = true;
    const promise = resolvePluginsPromise(inFlightRef, context, workspaceId);
    void promise.then((plugins) => {
      if (inFlightRef.current?.promise === promise) inFlightRef.current = undefined;
      if (mounted && !context.signal.aborted) setState({ context, workspaceId, plugins });
    });
    return () => {
      mounted = false;
    };
  }, [active, context, workspaceId, state]);
  const setPlugins = useCallback(
    (plugins: readonly PluginEntry[] | null) => {
      inFlightRef.current = undefined;
      setState({ context, workspaceId, plugins });
    },
    [context, workspaceId],
  );
  return {
    plugins: state && sameWorkspace(state.workspaceId, workspaceId) ? state.plugins : undefined,
    setPlugins,
  };
}

function useSettingsSlices(context: UiComponentContext, section: SettingsSectionId, revision: number): SettingsSlices {
  const cache = useSliceCache(revision);
  const [catalogAttempt, setCatalogAttempt] = useState(0);
  const space = useCachedSpace(context, cache, needSpace(section), revision);
  const counts = useCachedCounts(context, cache, section === "navigation", revision);
  const catalogs = useCachedCatalogs(context, cache, section === "catalogs", revision, catalogAttempt);
  const { plugins, setPlugins } = usePluginsSlice(context, section === "plugins");
  const retryCatalogs = useCallback(() => {
    delete cache.catalogs;
    delete cache.catalogsPromise;
    setCatalogAttempt((n) => n + 1);
  }, [cache]);
  const invalidateCaches = useCallback(() => {
    delete cache.space;
    delete cache.spacePromise;
    delete cache.counts;
    delete cache.countsPromise;
    delete cache.catalogs;
    delete cache.catalogsPromise;
  }, [cache]);
  return { space, counts, catalogs, plugins, setPlugins, retryCatalogs, invalidateCaches };
}

function MobileBackLink({ context }: { readonly context: UiComponentContext }): ReactElement {
  const Button = context.component<UiButtonProps>("ui.button");
  return (
    <div className="mb-3 md:hidden">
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

function SectionLoading({
  context,
  headingId,
  title,
  description,
  className,
}: {
  readonly context: UiComponentContext;
  readonly headingId: string;
  readonly title: string;
  readonly description?: string;
  readonly className?: string;
}): ReactElement {
  const PageHeader = context.component<UiPageHeaderProps>("ui.page-header");
  const PageLoading = context.component<UiPageLoadingProps>("ui.page-loading");
  return (
    <>
      <PageHeader
        id={headingId}
        title={title}
        {...(description !== undefined ? { description } : {})}
        {...(className !== undefined ? { className } : {})}
      />
      <PageLoading label={t("loading")} variant="strip" />
    </>
  );
}

function SpaceSectionView({
  context,
  space,
  onSaved,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly space: SpaceData | undefined;
  readonly onSaved: () => void;
  readonly headingId: string;
}): ReactElement {
  if (!space)
    return (
      <SectionLoading
        context={context}
        headingId={headingId}
        title={t("space")}
        description={t("admin-scope")}
        className="mb-2.5"
      />
    );
  return (
    <WorkspaceSection
      context={context}
      workspace={space.workspace}
      workspaces={space.workspaces}
      activeWorkspaceId={space.activeWorkspaceId}
      template={space.template}
      onSaved={onSaved}
      headingId={headingId}
    />
  );
}

function NavigationSectionView({
  context,
  slices,
  onSaved,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly slices: SettingsSlices;
  readonly onSaved: () => void;
  readonly headingId: string;
}): ReactElement {
  if (!slices.space || !slices.counts)
    return (
      <SectionLoading
        context={context}
        headingId={headingId}
        title={t("navigation")}
        description={t("navigation-desc")}
        className="mb-2.5"
      />
    );
  return (
    <WorkspaceNavigationSection
      context={context}
      workspaceId={slices.space.workspace?.id ?? ""}
      counts={slices.counts}
      onSaved={onSaved}
      headingId={headingId}
    />
  );
}

function PluginsOrCatalogsView({
  context,
  section,
  slices,
  onPluginsSaved,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly section: "plugins" | "catalogs";
  readonly slices: SettingsSlices;
  readonly onPluginsSaved: (nextPlugins: readonly PluginEntry[] | null) => void;
  readonly headingId: string;
}): ReactElement {
  if (section === "plugins") {
    if (slices.plugins === undefined)
      return (
        <SectionLoading
          context={context}
          headingId={headingId}
          title={t("plugins")}
          description={t("plugins-desc")}
          className="mb-3"
        />
      );
    return <PluginsSection context={context} plugins={slices.plugins} onSaved={onPluginsSaved} headingId={headingId} />;
  }
  if (!slices.catalogs) return <SectionLoading context={context} headingId={headingId} title={t("catalogs")} />;
  return (
    <CatalogsAside
      context={context}
      sources={slices.catalogs.sources}
      failed={!slices.catalogs.ok}
      onRetry={slices.retryCatalogs}
      headingId={headingId}
    />
  );
}

function SectionContent({
  context,
  section,
  slices,
  onSaved,
  onPluginsSaved,
  headingId,
}: {
  readonly context: UiComponentContext;
  readonly section: SettingsSectionId;
  readonly slices: SettingsSlices;
  readonly onSaved: () => void;
  readonly onPluginsSaved: (nextPlugins: readonly PluginEntry[] | null) => void;
  readonly headingId: string;
}): ReactElement {
  if (section === "interface")
    return (
      <PersonalSettings context={context} headingId={headingId} {...(context.roles ? { roles: context.roles } : {})} />
    );
  if (section === "pairing") return <PairingForm context={context} headingId={headingId} />;
  if (section === "ai-agent") return <AiAgentSection context={context} />;
  if (section === "space")
    return <SpaceSectionView context={context} space={slices.space} onSaved={onSaved} headingId={headingId} />;
  if (section === "navigation")
    return <NavigationSectionView context={context} slices={slices} onSaved={onSaved} headingId={headingId} />;
  return (
    <PluginsOrCatalogsView
      context={context}
      section={section}
      slices={slices}
      onPluginsSaved={onPluginsSaved}
      headingId={headingId}
    />
  );
}

function settingsSections() {
  return SETTINGS_SECTIONS.map((item) => ({
    id: item.id,
    label: item.label(),
    description: item.description(),
    group: item.group,
    href: sectionHref(item.id),
    ...(item.icon ? { icon: item.icon } : {}),
  }));
}

function SettingsLayout({
  context,
  explicit,
  adminAllowed,
  headingId,
  sectionBody,
}: {
  readonly context: UiComponentContext;
  readonly explicit: string | undefined;
  readonly adminAllowed: boolean;
  readonly headingId: string;
  readonly sectionBody: ReactElement;
}): ReactElement {
  const WorkspaceSettings = context.component<UiWorkspaceSettingsProps>("ui.workspace-settings");
  const sections = settingsSections();
  return (
    <WorkspaceSettings
      title={t("title")}
      access={adminAllowed ? "admin" : "user"}
      sections={sections}
      showingSection={explicit !== undefined}
      headingId={headingId}
    >
      {explicit ? (
        <>
          <MobileBackLink context={context} />
          {sectionBody}
        </>
      ) : (
        sectionBody
      )}
    </WorkspaceSettings>
  );
}

function useSettingsPageTitle(
  context: UiComponentContext,
  explicit: string | undefined,
  active: SettingsSectionId,
): void {
  const activeMeta = SETTINGS_SECTIONS.find((section) => section.id === active);
  const tabKey = context.activeTab?.key ?? hashHref(...(context.route ?? []));
  const tabTitle = explicit && activeMeta ? `${t("title")} · ${activeMeta.label()}` : t("title");
  useEffect(() => {
    context.setPageTitle?.(tabKey, tabTitle);
  }, [context.setPageTitle, tabKey, tabTitle]);
}

export default function SettingsView({ context }: UiReactComponentProps): ReactElement {
  const headingId = useId();
  const { explicit, active, adminAllowed } = useSettingsSection(context.operations);
  useSettingsPageTitle(context, explicit, active);
  const [revision, setRevision] = useState(0);
  const slices = useSettingsSlices(context, active, revision);
  const onSaved = useCallback(() => {
    setRevision((n) => n + 1);
    context.reload?.();
  }, [context]);
  const onPluginsSaved = useCallback(
    (nextPlugins: readonly PluginEntry[] | null) => {
      slices.setPlugins(nextPlugins);
      slices.invalidateCaches();
      context.reload?.();
    },
    [context, slices],
  );
  const sectionBody = (
    <section aria-labelledby={headingId} data-settings-section={active} className="pref-wrap min-w-0">
      <SectionContent
        context={context}
        section={active}
        slices={slices}
        onSaved={onSaved}
        onPluginsSaved={onPluginsSaved}
        headingId={headingId}
      />
    </section>
  );
  return (
    <SettingsLayout
      context={context}
      explicit={explicit}
      adminAllowed={adminAllowed}
      headingId={headingId}
      sectionBody={sectionBody}
    />
  );
}
