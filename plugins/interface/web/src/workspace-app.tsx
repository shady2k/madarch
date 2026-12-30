import { renderOutlines } from "./inspection-outlines.tsx";
import { pickComponent, readComponents, watchInspection } from "./inspection-snapshot.ts";
import type { UiInspectorProps } from "@madarch/contract-ui";
import {
  useAllowedPages,
  useWorkspaceNavigation,
  useHashState,
  useLegacyObjectNormalize,
  usePageTitles,
  useShellScroll,
  useTabScrollSync,
  useTabStates,
  useWorkspaceExtra,
} from "./workspace-state.ts";
import { useWorkspaceOperations } from "./workspace-operations.ts";
import { translateOperations, translatePage } from "./translate-operations.ts";
import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  roleSetFromState,
  roleSourceFromPages,
  targetHref,
  targetKey,
  type UiActiveTab,
  type UiPageLoadingProps,
  type UiRoleSet,
  type UiRoleSource,
  type UiShellProps,
  type UiTarget,
} from "@madarch/contract-ui";
import { invoke } from "./operations-client.ts";
import { UiRuntimeContext, type createVersionBus } from "./react-registry.tsx";
import type { loadSlots } from "./slots.ts";
import { ActivePageView } from "./workspace-page.tsx";
import { buildRootContext } from "./workspace-node-hooks.ts";
import { pageAllowed } from "./slot-routes.ts";
import { useActiveRoute, type RouteState } from "./workspace-route.ts";

type Slots = ReturnType<typeof loadSlots>;
const emptySubscribe = () => () => {};
const zero = () => 0;
const defaultLanguage = () => "en";

function renderPageContent(pageState: RouteState, viewKey: string, slots: Slots): ReactElement {
  if (pageState.error) return <p role="alert">{pageState.error}</p>;
  if (pageState.loading && !pageState.entry) {
    if (!slots.components.has("ui.page-loading")) {
      return (
        <span className="ui-visually-hidden" role="status">
          {t("loading")}
        </span>
      );
    }
    const Loading = slots.component<UiPageLoadingProps>("ui.page-loading");
    return <Loading label={t("loading")} variant="strip" />;
  }
  if (pageState.entry && pageState.env) {
    return <ActivePageView key={`${pageState.entry.pageId}:${viewKey}`} entry={pageState.entry} env={pageState.env} />;
  }
  return <p role="alert">{t("page-unavailable")}</p>;
}

type RoleOperations = ReturnType<typeof useWorkspaceOperations>;
interface RoleState {
  readonly operations: RoleOperations["operations"];
  readonly source: UiRoleSource;
  readonly roles?: UiRoleSet | undefined;
}

function useActiveRoles(slots: Slots, ops: RoleOperations, pagesVersion: number): UiRoleSet | undefined {
  const pages = useMemo(() => [...slots.pages.values()].map((entry) => ({ page: entry.page })), [slots, pagesVersion]);
  const source = useMemo(() => roleSourceFromPages(pages), [pages]);
  const { operations, signal } = ops;
  const hasOp = Boolean(source && operations.some(({ name }) => name === source.operation));
  const [state, setState] = useState<RoleState>();
  useEffect(() => {
    if (!source || !hasOp) return;
    let active = true;
    void invoke(source.operation, source.input ?? {}, signal)
      .then((raw) => {
        if (active) setState({ operations, source, roles: roleSetFromState(raw) });
      })
      .catch(() => {
        if (active) setState({ operations, source });
      });
    return () => {
      active = false;
    };
  }, [source, hasOp, operations, signal]);
  if (!source || !hasOp || state?.operations !== operations || state.source !== source) return undefined;
  return state.roles;
}

function useWorkspaceLanguage(): string {
  const runtime = localization();
  const language = useSyncExternalStore(runtime?.subscribe ?? emptySubscribe, runtime?.language ?? defaultLanguage);
  useEffect(() => {
    document.title = t("title");
  }, [language]);
  return language;
}

function useLocalizedOperations(reloadTick: number, language: string) {
  const raw = useWorkspaceOperations(reloadTick);
  return useMemo(() => ({ ...raw, operations: translateOperations(raw.operations) }), [raw, language]);
}

function buildActiveTab(
  activeTarget: UiTarget | undefined,
  pageTitles: Readonly<Record<string, string>>,
  tabId: string,
): UiActiveTab | undefined {
  if (!activeTarget) return undefined;
  const fallback = activeTarget.kind === "page" ? activeTarget.pageId : activeTarget.ref.id;
  return { key: tabId, target: activeTarget, href: targetHref(activeTarget), title: pageTitles[tabId] ?? fallback };
}

function useActivePage(pageState: RouteState, language: string) {
  return useMemo<UiShellProps["activePage"]>(() => {
    if (pageState.loading || !pageState.entry) return undefined;
    const { pageId, page } = pageState.entry;
    return { pageId, route: pageState.route, page: translatePage(pageId, page) };
  }, [pageState.entry, pageState.loading, pageState.route, language]);
}

function objectRouteAllowed(page: ReturnType<Slots["pages"]["get"]>, ops: ReturnType<typeof useWorkspaceOperations>) {
  return Boolean(page && !page.page.route && ops.current && pageAllowed(page, ops.operations));
}

function useWorkspaceCore(slots: Slots, access: ReturnType<typeof createVersionBus> | undefined) {
  const language = useWorkspaceLanguage();
  const { hashState, syncHash } = useHashState();
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
    // The registry read publishes a diff over the existing UI event stream.
    void fetch("/api/ui", { cache: "no-store" }).catch(() => undefined);
  }, []);
  const accessKey =
    reloadTick + useSyncExternalStore(access?.subscribe ?? emptySubscribe, access?.version ?? zero, zero);
  const opsState = useLocalizedOperations(accessKey, language);
  const pagesVersion = useSyncExternalStore(slots.subscribePages, slots.pagesVersion, slots.pagesVersion);
  const objectPage = slots.pages.get("object");
  const canNormalize = Boolean(objectPage && !objectPage.page.route);
  const legacyTarget = useLegacyObjectNormalize(hashState.route, opsState, syncHash, canNormalize);
  const activeTarget = hashState.target ?? legacyTarget;
  const pages = useAllowedPages(slots, opsState, pagesVersion, language);
  const navigation = useWorkspaceNavigation(opsState);
  const objectRouteAvailable = objectRouteAllowed(objectPage, opsState);
  return {
    language,
    hashState,
    reload,
    accessKey,
    opsState,
    activeTarget,
    pages,
    pagesVersion,
    navigation,
    objectRouteAvailable,
  };
}

function useTabCallbacks(clearPageTitle: (k: string) => void, clearTabState: (k: string) => void) {
  const onSelectTab = useCallback((href: string) => {
    if (location.hash !== href) location.hash = href;
  }, []);
  const onCloseTab = useCallback(
    (key: string) => {
      clearPageTitle(key);
      clearTabState(key);
    },
    [clearPageTitle, clearTabState],
  );
  return { onSelectTab, onCloseTab };
}

function useWorkspaceBundle(slots: Slots, access: ReturnType<typeof createVersionBus> | undefined) {
  const c = useWorkspaceCore(slots, access);
  const { pageTitles, setPageTitle, clearPageTitle } = usePageTitles(c.accessKey, c.opsState.current);
  const { scroll, onScrollContainer } = useShellScroll();
  const scope = String(c.accessKey);
  const tabId = c.activeTarget ? targetKey(c.activeTarget, scope) : `${scope}|${hashHref(...c.hashState.route)}`;
  const { tabState, setTabState, setTabStateFor, clearTabState } = useTabStates(c.accessKey, c.opsState.current, tabId);
  useTabScrollSync(tabId, scroll, tabState?.scrollTop, setTabStateFor);
  const activeTab = useMemo(
    () => buildActiveTab(c.activeTarget, pageTitles, tabId),
    [c.activeTarget, pageTitles, tabId],
  );
  const { onSelectTab, onCloseTab } = useTabCallbacks(clearPageTitle, clearTabState);
  const roles = useActiveRoles(slots, c.opsState, c.pagesVersion);
  const extra = useWorkspaceExtra({
    route: c.hashState.route,
    activeTarget: c.activeTarget,
    tabState,
    setTabState,
    pages: c.pages,
    navigation: c.navigation,
    objectRouteAvailable: c.objectRouteAvailable,
    reload: c.reload,
    ...(roles ? { roles } : {}),
    setPageTitle,
    clearPageTitle,
    scroll,
    discoveryCurrent: c.opsState.current,
  });
  return { ...c, activeTab, pageTitles, onScrollContainer, onSelectTab, onCloseTab, tabId, roles, extra };
}

interface WorkspaceAppProps {
  readonly slots: Slots;
  readonly access?: ReturnType<typeof createVersionBus>;
  readonly rootComponentId: string;
  readonly buildSha?: string;
}

function WorkspaceInspector({ slots, buildSha }: { readonly slots: Slots; readonly buildSha: string | undefined }) {
  if (slots.components.get("ui.component-inspector")?.framework !== "react") return null;
  const Inspector = slots.component<UiInspectorProps>("ui.component-inspector");
  return (
    <Inspector
      renderOutlines={renderOutlines}
      read={readComponents}
      watch={watchInspection}
      pick={pickComponent}
      {...(buildSha ? { buildSha } : {})}
    />
  );
}

function WorkspacePairing({
  slots,
  context,
}: Pick<WorkspaceAppProps, "slots"> & { context: ReturnType<typeof buildRootContext> }) {
  const Pairing = context.hasReactComponent?.("page.settings.pairing-consent")
    ? slots.component("page.settings.pairing-consent")
    : undefined;
  return Pairing ? <Pairing context={context} /> : null;
}
export function WorkspaceApp({ slots, access, rootComponentId, buildSha }: WorkspaceAppProps): ReactElement {
  const s = useWorkspaceBundle(slots, access);
  const pageState = useActiveRoute(slots, s.opsState, s.extra, s.hashState.malformed, s.activeTab, s.pagesVersion);
  const activePage = useActivePage(pageState, s.language);
  const rootCtx = buildRootContext(slots, rootComponentId, s.opsState, invoke, { ...s.extra, activeTab: s.activeTab });
  const Root = slots.component<UiShellProps>(rootComponentId);
  const rootProps: UiShellProps = {
    route: s.hashState.route,
    pageTitles: s.pageTitles,
    onScrollContainer: s.onScrollContainer,
    onSelectTab: s.onSelectTab,
    onCloseTab: s.onCloseTab,
    ...(s.activeTarget ? { activeTarget: s.activeTarget } : {}),
    ...(s.activeTab ? { activeTab: s.activeTab } : {}),
    ...(activePage ? { activePage } : {}),
    ...(buildSha ? { buildSha } : {}),
  };
  return (
    <UiRuntimeContext.Provider value={rootCtx}>
      <Root {...rootProps}>{renderPageContent(pageState, JSON.stringify([s.tabId, s.activeTarget?.view]), slots)}</Root>
      <WorkspacePairing slots={slots} context={rootCtx} />
      <WorkspaceInspector slots={slots} buildSha={buildSha} />
    </UiRuntimeContext.Provider>
  );
}
