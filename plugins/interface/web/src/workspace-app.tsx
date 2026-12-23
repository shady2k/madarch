import { useAllowedPages, useHashRoute, usePageTitles } from "./workspace-state.ts";
import { useWorkspaceOperations } from "./workspace-operations.ts";
import { translateOperations, translatePage } from "./translate-operations.ts";
import { t } from "./messages.ts";
import { localization } from "@madarch/contract-i18n";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from "react";
import type { UiShellProps } from "@madarch/contract-ui";
import { invoke } from "./operations-client.ts";
import { UiRuntimeContext, type createVersionBus } from "./react-registry.tsx";
import type { loadSlots } from "./slots.ts";
import { ActivePageView } from "./workspace-page.tsx";
import { buildRootContext } from "./workspace-node-hooks.ts";
import { useShellScroll } from "./workspace-hash.ts";
import { useActiveRoute, type RouteState } from "./workspace-route.ts";

type Slots = ReturnType<typeof loadSlots>;

function renderPageContent(pageState: RouteState, currentRoute: readonly string[]): ReactElement {
  if (pageState.error) return <p role="alert">{pageState.error}</p>;
  if (pageState.loading && !pageState.entry) return <p>{t("loading")}</p>;
  if (pageState.entry && pageState.env) {
    return (
      <ActivePageView
        key={`${pageState.entry.pageId}:${currentRoute.join("/")}`}
        entry={pageState.entry}
        env={pageState.env}
      />
    );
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

interface WorkspaceAppProps {
  readonly slots: Slots;
  readonly access?: ReturnType<typeof createVersionBus>;
  readonly rootComponentId: string;
  readonly buildSha?: string;
}

export function WorkspaceApp({ slots, access, rootComponentId, buildSha }: WorkspaceAppProps): ReactElement {
  const language = useWorkspaceLanguage();
  const currentRoute = useHashRoute();
  const [reloadTick, setReloadTick] = useState(0);
  const reload = useCallback(() => {
    setReloadTick((n) => n + 1);
  }, []);
  const accessVersion = useSyncExternalStore(access?.subscribe ?? emptySubscribe, access?.version ?? zero, zero);
  const accessKey = reloadTick + accessVersion;
  const opsState = useLocalizedOperations(accessKey, language);
  const { pageTitles, setPageTitle } = usePageTitles(accessKey, opsState.current);
  const pagesVersion = useSyncExternalStore(slots.subscribePages, slots.pagesVersion, slots.pagesVersion);
  const pages = useAllowedPages(slots, opsState, pagesVersion, language);
  const { scroll, onScrollContainer } = useShellScroll();
  const extra = {
    route: currentRoute,
    pages,
    reload,
    setPageTitle,
    clearPageTitle: noopClear,
    scroll,
    discoveryCurrent: opsState.current,
  };
  const pageState = useActiveRoute(slots, opsState, extra, false);
  const activePage = useActivePage(pageState, language);
  const rootCtx = buildRootContext(slots, rootComponentId, opsState, invoke, extra);
  const Root = slots.component<UiShellProps>(rootComponentId);
  const rootProps = {
    route: currentRoute,
    pageTitles,
    onScrollContainer,
    ...(activePage ? { activePage } : {}),
    ...(buildSha ? { buildSha } : {}),
  };
  return (
    <UiRuntimeContext.Provider value={rootCtx}>
      <Root {...rootProps}>{renderPageContent(pageState, currentRoute)}</Root>
    </UiRuntimeContext.Provider>
  );
}

const emptySubscribe = () => () => {};
const zero = () => 0;
const defaultLanguage = () => "en";
const noopClear = () => {};

function useActivePage(pageState: RouteState, language: string) {
  return useMemo<UiShellProps["activePage"]>(() => {
    if (pageState.loading || !pageState.entry) return undefined;
    const { pageId, page } = pageState.entry;
    return { pageId, route: pageState.route, page: translatePage(pageId, page) };
  }, [pageState.entry, pageState.loading, pageState.route, language]);
}
