import {
  useAllowedPages,
  useHashState,
  useLegacyObjectNormalize,
  usePageTitles,
  useShellScroll,
  useTabStates,
} from "./workspace-state.ts";
import { useWorkspaceOperations } from "./workspace-operations.ts";
import { translateOperations, translatePage } from "./translate-operations.ts";
import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import {
  hashHref,
  targetHref,
  targetKey,
  type UiActiveTab,
  type UiShellProps,
  type UiTarget,
} from "@madarch/contract-ui";
import { invoke } from "./operations-client.ts";
import { UiRuntimeContext, type createVersionBus } from "./react-registry.tsx";
import type { loadSlots } from "./slots.ts";
import { ActivePageView } from "./workspace-page.tsx";
import { buildRootContext } from "./workspace-node-hooks.ts";
import { useActiveRoute, type RouteState } from "./workspace-route.ts";

type Slots = ReturnType<typeof loadSlots>;
const emptySubscribe = () => () => {};
const zero = () => 0;
const defaultLanguage = () => "en";

function renderPageContent(pageState: RouteState, viewKey: string): ReactElement {
  if (pageState.error) return <p role="alert">{pageState.error}</p>;
  if (pageState.loading && !pageState.entry) return <p>{t("loading")}</p>;
  if (pageState.entry && pageState.env) {
    return <ActivePageView key={`${pageState.entry.pageId}:${viewKey}`} entry={pageState.entry} env={pageState.env} />;
  }
  return <p role="alert">{t("page-unavailable")}</p>;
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

function buildShellProps(
  route: readonly string[],
  pageTitles: Readonly<Record<string, string>>,
  onScrollContainer: UiShellProps["onScrollContainer"],
  opts: {
    activeTarget?: UiTarget | undefined;
    activeTab?: UiActiveTab | undefined;
    activePage?: UiShellProps["activePage"] | undefined;
    buildSha?: string | undefined;
  },
): UiShellProps {
  return {
    route,
    pageTitles,
    ...(onScrollContainer ? { onScrollContainer } : {}),
    ...(opts.activeTarget ? { activeTarget: opts.activeTarget } : {}),
    ...(opts.activeTab ? { activeTab: opts.activeTab } : {}),
    ...(opts.activePage ? { activePage: opts.activePage } : {}),
    ...(opts.buildSha ? { buildSha: opts.buildSha } : {}),
  };
}

function useActivePage(pageState: RouteState, language: string) {
  return useMemo<UiShellProps["activePage"]>(() => {
    if (pageState.loading || !pageState.entry) return undefined;
    const { pageId, page } = pageState.entry;
    return { pageId, route: pageState.route, page: translatePage(pageId, page) };
  }, [pageState.entry, pageState.loading, pageState.route, language]);
}

interface WorkspaceAppProps {
  readonly slots: Slots;
  readonly access?: ReturnType<typeof createVersionBus>;
  readonly rootComponentId: string;
  readonly buildSha?: string;
}

function useWorkspaceCore(slots: Slots, access: ReturnType<typeof createVersionBus> | undefined) {
  const language = useWorkspaceLanguage();
  const hashState = useHashState();
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  const accessKey =
    reloadTick + useSyncExternalStore(access?.subscribe ?? emptySubscribe, access?.version ?? zero, zero);
  const opsState = useLocalizedOperations(accessKey, language);
  const legacyTarget = useLegacyObjectNormalize(hashState.route, opsState);
  const activeTarget = hashState.target ?? legacyTarget;
  const pagesVersion = useSyncExternalStore(slots.subscribePages, slots.pagesVersion, slots.pagesVersion);
  const pages = useAllowedPages(slots, opsState, pagesVersion, language);
  return { language, hashState, reload, accessKey, opsState, activeTarget, pages };
}

function useWorkspaceBundle(slots: Slots, access: ReturnType<typeof createVersionBus> | undefined) {
  const { language, hashState, reload, accessKey, opsState, activeTarget, pages } = useWorkspaceCore(slots, access);
  const { pageTitles, setPageTitle, clearPageTitle } = usePageTitles(accessKey, opsState.current);
  const { scroll, onScrollContainer } = useShellScroll();
  const tabId = activeTarget ? targetKey(activeTarget) : hashHref(...hashState.route);
  const { tabState, setTabState } = useTabStates(accessKey, opsState.current, tabId);
  const activeTab = useMemo(() => buildActiveTab(activeTarget, pageTitles, tabId), [activeTarget, pageTitles, tabId]);
  const extra = useMemo(
    () => ({
      route: hashState.route,
      activeTarget,
      activeTab,
      tabState,
      setTabState,
      pages,
      reload,
      setPageTitle,
      clearPageTitle,
      scroll,
      discoveryCurrent: opsState.current,
    }),
    [
      hashState.route,
      activeTarget,
      activeTab,
      tabState,
      setTabState,
      pages,
      reload,
      setPageTitle,
      clearPageTitle,
      scroll,
      opsState.current,
    ],
  );
  return { language, hashState, opsState, activeTarget, activeTab, pageTitles, onScrollContainer, tabId, extra };
}

export function WorkspaceApp({ slots, access, rootComponentId, buildSha }: WorkspaceAppProps): ReactElement {
  const s = useWorkspaceBundle(slots, access);
  const pageState = useActiveRoute(slots, s.opsState, s.extra, s.hashState.malformed);
  const activePage = useActivePage(pageState, s.language);
  const rootCtx = buildRootContext(slots, rootComponentId, s.opsState, invoke, s.extra);
  const Root = slots.component<UiShellProps>(rootComponentId);
  const rootProps = buildShellProps(s.hashState.route, s.pageTitles, s.onScrollContainer, {
    activeTarget: s.activeTarget,
    activeTab: s.activeTab,
    activePage,
    buildSha,
  });
  return (
    <UiRuntimeContext.Provider value={rootCtx}>
      <Root {...rootProps}>{renderPageContent(pageState, s.tabId)}</Root>
    </UiRuntimeContext.Provider>
  );
}
