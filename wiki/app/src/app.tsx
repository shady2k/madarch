/**
 * The wiki's one page mechanism (decision 0036, sections 6 and 7) inside the product's frame: the product's card and its
 * sections in the sidebar, the breadcrumb and the reader's controls in the top bar, and below them the page the address
 * names. Once the catalogue is published, the app reads the product's bootstrap and navigation, composes the page its
 * address names, and asks the graph one operation for it. A press re-asks the operation with the variables it named.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useLayoutEffect, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { EVERY_ROLE, composePage, diagramInputsOf, splitResponse, type Bootstrap, type PageComposition } from '../../../src/page-contract/index.js';
import { basePathOf, codesOf, fetchProducts, postQuery, readBootstrap, readNavigation, type Navigation, type ProductsAnswer, type PublicationState } from './client.js';
import { currentPublicationEpoch, isCatalogueGateOpen, registerStatusGate, reportOffline, setConnectionProbe, useConnection } from './connection.js';
import { ConnectionBanner } from './components/connection-banner.js';
import {
  CommandReadGateContext, readProblemsCount, readProduct, readReaderSettings, timeoutRefusalOf, refreshFillStatus, saveReaderRole,
  kindsOnPage, useChangeStream, useCommandRead, ChangeStreamEnabled, noticeMoves,
  type ChangeNotice, type ProblemSummary, type ReaderSettingsAnswer,
} from './components/command.js';
import { MissingManifest } from './components/missing-manifest.js';
import { adoptProductLanguage, normalizeLanguage, setWikiLanguage } from './i18n.js';
import { frameWord, FrameNavigation, FrameToolbar, PhoneNavigation } from './frame.js';
import { pageTitleOf } from './components/header.js';
import { PageTabs } from './components/page-tabs.js';
import { grownByKind, useLiveRun } from './components/run-indicator.js';
import { activateTab, activeAddress, addressInTab, closeTab, followWindow, openPage, recallTabs, rememberTabs, sessionStorageOrNull, titleTab, type TabsState } from './tabs.js';
import { KitPage } from './kit-page.js';
import { ADDRESS_EVENT, parseAddress, routeOf, type FramePage } from './address.js';
import { withSpan } from './trace.js';
import { PageView, type PageRuntime } from './page.js';
import { Alert, AlertDescription } from './components/ui/alert.js';
import {
  ShellContent, ShellDocument, ShellError, ShellFixed, ShellMain, ShellNavigationLoading, ShellRow, ShellScroll, ShellSidebar,
  ShellToolbarLoading, ShellUpdate,
} from './components/ui/shell.js';
import { PageLoading, PageLoadingStrip, LOADING_HOLD_MS } from './components/ui/page-loading.js';
import { PageBreadcrumb } from './components/ui/breadcrumb.js';
import { Paragraph, Stack, STACK_LAYOUT } from './components/ui/typography.js';
import { TooltipProvider } from './components/ui/tooltip.js';
import { RoleFirstVisit } from './components/role-first.js';
import { STALE_STRUCTURE } from './stale.js';
import { usePageRead } from './page-read.js';

const ROLE_KEY = 'madarch-wiki-role';

/** The section a template-bound address stands for, when the page has a name of the frame's own. */
function templateTask(template: string | undefined, t: TFunction): string | null {
  if (template === 'catalogue') return t('navigation.catalogue');
  if (template === 'glossary') return t('knowledge.glossary.title');
  if (template === 'search') return t('knowledge.searchResults');
  if (template === 'prepare') return t('prepare.title');
  if (template === 'runs') return t('navigation.runs');
  if (template === 'run') return t('knowledge.fillRun.title');
  if (template === 'problems') return t('loop.problemsTitle');
  if (template === 'sources') return t('navigation.documents');
  if (template === 'source-evidence') return t('knowledge.source.open');
  if (template === 'settings') return t('settings.title');
  return null;
}

function storedRole(): string {
  try {
    return window.localStorage.getItem(ROLE_KEY) ?? EVERY_ROLE;
  } catch {
    return EVERY_ROLE;
  }
}

function keepRole(value: string): void {
  try {
    window.localStorage.setItem(ROLE_KEY, value);
  } catch {
    // A browser that refuses storage keeps the choice for this page only.
  }
}

/** The folder this wiki is served under, from a products home's address; a server that serves one product answers none. */
function servedFolderOf(base: string): string | null {
  if (!base.startsWith('/products/')) return null;
  return decodeURIComponent(base.slice('/products/'.length));
}

/** What one page's answer holds: its composition, the variables it was asked with, the sections' data and its address. */
interface Loaded {
  readonly composition: PageComposition;
  readonly variables: Record<string, unknown>;
  readonly data: Record<string, unknown>;
  /** The address the answer was asked for: a page whose address moved keeps its last data until the next answer stands. */
  readonly address: string;
  readonly missing?: boolean;
  readonly reader: string;
  /**
   * The entity the answer stands for (ALX-3440, defect 1): the page keeps the context it drew, so its sections name the
   * subject of the answer that stands and never the address in front.
   */
  readonly subject?: string;
  /** What the composition refused, when it still names the page: the page says it above its sections (madarch-64o5.134). */
  readonly findings?: PageComposition['findings'];
}

/**
 * The kinds and edges the page in front draws in its pictures: the kinds its answer holds, and the contract names the
 * queries of its diagram sections state — the ERD of a database draws its tables and their columns through the edges its
 * own query names, which the page's answer need not hold (ALX-3461). Only a diagram's own query is read, by the syntax
 * tree: a kind another section names in a relation it excludes is no input of a picture (the review of ALX-3478,
 * finding 2). A notice that moved no name in this set moved nothing a picture shows.
 */
function pageKindsOf(loaded: Loaded | null, declared: readonly string[]): ReadonlySet<string> {
  if (loaded === null) return new Set();
  const kinds = new Set(kindsOnPage(loaded.data));
  for (const name of diagramInputsOf(loaded.composition, declared)) kinds.add(name);
  return kinds;
}

/**
 * The page's own state that a page composed again keeps (ALX-3461): the variables the page in front held for this very
 * address and reader, kept to the ones the new composition's operation declares. A template's own variables are the
 * page's starting state, never a reset of what the reader set — a filter the reader pressed, the sort, the page.
 */
function carriedOf(composition: PageComposition, variables: Record<string, unknown>): Record<string, unknown> {
  const carried: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(variables)) if (composition.operation.includes(`$${name}`)) carried[name] = value;
  return carried;
}

/**
 * A failure the frame states: the whole frame's (`address` undefined), or the page's own — an answer for an address the
 * reader has left is not a failure of the page in front, and it must not hide that page's shapes (ALX-2621, finding 1).
 */
interface Failure {
  readonly message: string;
  readonly address?: string;
}

export function App(): ReactElement {
  const { i18n, t } = useTranslation();
  const language = normalizeLanguage(i18n.resolvedLanguage);
  const connection = useConnection();
  const [base] = useState(() => basePathOf(window.location.pathname));
  const [path, setPath] = useState(() => window.location.pathname.slice(base.length) + window.location.search + window.location.hash);
  // The window's open pages: the reader's own state, kept for this window alone (a reload keeps it).
  const storage = useMemo(() => sessionStorageOrNull(), []);
  const [tabs, setTabs] = useState<TabsState>(() => recallTabs(storage, base, path));
  const tabsNow = useRef(tabs);
  const [role, setRole] = useState(storedRole);
  const reader = `${language}\u0000${role}`;
  const [bootstrap, setBootstrap] = useState<Bootstrap | null>(null);
  const [navigation, setNavigation] = useState<Navigation | null>(null);
  // The frame already reads status for the live run. The catalogue state in that answer also gates its first reads.
  useEffect(() => registerStatusGate(), []);
  const liveRun = useLiveRun(base);
  const { data: status, error: statusError, busy: statusBusy, reload: reloadStatus } = liveRun.status;
  const publicationStatus = connection.publication?.status ?? status?.publication;
  const publication: PublicationState | null = connection.publication ?? (
    publicationStatus === 'pending' || publicationStatus === 'failed'
      ? { status: publicationStatus, message: status?.publicationMessage ?? null }
      : null
  );
  const ready = connection.publication === null && publicationStatus === 'published';
  const catalogueReady = ready && !connection.statusStale;
  const [streamOpened, setStreamOpened] = useState(false);
  useEffect(() => {
    if (connection.offline || statusBusy) return;
    if (connection.statusStale) {
      reloadStatus();
      return;
    }
    if (ready || (status === null && publication === null)) return;
    const waitMs = publication?.status === 'pending'
      ? Math.max(1000, connection.publicationRetryAfterMs)
      : Math.max(5000, connection.publicationRetryAfterMs);
    const timer = setTimeout(reloadStatus, waitMs);
    return () => { clearTimeout(timer); };
  }, [connection.offline, connection.publicationRetryAfterMs, connection.statusStale, publication?.status, ready, reloadStatus, status === null, statusBusy]);
  // The run page polls its own run; the problems listing reads the whole product and would stand in its way while a
  // fill writes. Its count is read on every other page.
  const onRunPage = path.split('?')[0] === '/p/run';
  const problems = useCommandRead<ProblemSummary>('problems-summary', (signal) => readProblemsCount(base, signal), !onRunPage, catalogueReady && streamOpened);
  const identity = useCommandRead<{ readonly id: string; readonly name: string }>('frame-identity', (signal) => readProduct(base, signal));
  // The products this server serves, for the top bar's switcher and the «?» of madarch's own docs.
  const products = useCommandRead<ProductsAnswer>('products', (signal) => fetchProducts(base, signal), true, catalogueReady);
  const grown = useMemo(() => grownByKind(liveRun.run), [liveRun.run]);
  const savedRole = useCommandRead<ReaderSettingsAnswer>('reader-settings', (signal) => readReaderSettings(base, signal), true, catalogueReady);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  // The page in front as the last answer left it, for the handlers that decide whether a notice moves it (ALX-3461): the
  // state the page holds and the kinds its answer shows.
  const loadedNow = useRef<Loaded | null>(null);
  loadedNow.current = loaded;
  const kindsShown = useMemo(() => pageKindsOf(loaded, navigation === null ? [] : navigation.kinds.map((one) => one.kind)), [loaded, navigation]);
  const pageKinds = useRef<ReadonlySet<string>>(kindsShown);
  pageKinds.current = kindsShown;
  const [lastDataAt, setLastDataAt] = useState<number | null>(null);
  const [diagramRevision, setDiagramRevision] = useState<string>();
  const [changedKinds, setChangedKinds] = useState<ReadonlySet<string>>(new Set());
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const navigationRequest = useRef(0);
  const [refreshFailed, setRefreshFailed] = useState(false);
  const [failedNavigation, setFailedNavigation] = useState<string | null>(null);
  const [updated, setUpdated] = useState(0);
  const [failure, setFailure] = useState<Failure | null>(null);
  // The graph answered NO_MANIFEST: a product whose kinds manifest a fill has still to write (madarch-64o5.133).
  const [noManifest, setNoManifest] = useState(false);
  const [busy, setBusy] = useState(false);
  const bootstrapVersion = useRef(0);
  const bootstrappedFor = useRef<string | undefined>(undefined);


  // The address the page is composed for (ALX-3122): the catalogue's own state — its filters, its selection mode and the
  // kinds it names — is written into the address bar for a reload and a Back, and a press of it never re-composes or re-asks
  // the page a reader is filtering. The address in front is the whole address, so a deep link still binds the variables it
  // names; the route is what the page is *asked* for, and the slice above is no part of it (ALX-3148, item 2).
  const route = useMemo(() => routeOf(path), [path]);
  const address = useMemo(() => {
    const url = new URL(path, window.location.origin);
    return parseAddress(url.pathname, url.search, '');
  }, [path]);

  /** The tabs as the press left them: the handlers read the latest, and the bar is drawn from the state. */
  const applyTabs = useCallback((next: TabsState): void => {
    tabsNow.current = next;
    setTabs(next);
  }, []);
  useEffect(() => { rememberTabs(storage, base, tabs); }, [base, storage, tabs]);

  /** Shows the page the tab in front names: the address bar and the page below move with it, as a page load would. */
  const show = useCallback((address: string): void => {
    if (address === path) return;
    window.history.pushState({}, '', base + address);
    setPath(address);
    // A press on a link scrolls the page it opens to its top, as a page load would: the work area is the column that
    // scrolls, not the window.
    document.querySelector('[data-testid="shell-content"]')?.scrollTo({ top: 0 });
  }, [base, path]);

  /**
   * A press on a page's address: a plain press shows it in the tab in front, a control or command press in a tab of its
   * own. An address another tab already holds brings that tab forward instead of standing twice.
   */
  const open = useCallback((next: string, options?: { readonly newTab?: boolean }): void => {
    // A component names an address of the app; a rendered link carries the base the app is served under.
    const address = base !== '' && next.startsWith(base) ? next.slice(base.length) : next;
    const state = openPage(tabsNow.current, address, options?.newTab === true);
    applyTabs(state);
    show(activeAddress(state));
  }, [applyTabs, base, show]);

  /**
   * A page's own filter writes its address without asking the page again (ALX-3122): the address bar and the tab in front
   * follow it, so a reload and a Back open the page at the filters it was left at, and the answer the page holds stands —
   * filtering data already read is the page's state, never a read. A route that moves is a page load, and `show` holds it.
   */
  const quiet = useCallback((next: string): void => {
    const address = base !== '' && next.startsWith(base) ? next.slice(base.length) : next;
    if (address === path) return;
    window.history.replaceState({}, '', base + address);
    // The tab in front names the address the page's own state wrote (ALX-3097, ALX-3122): the page did not move, so its
    // name stays, and no neighbouring tab comes forward — a filter is no reason to leave the page being read.
    applyTabs(addressInTab(tabsNow.current, address));
    setPath(address);
  }, [applyTabs, base, path]);

  /** A press on a tab brings the page it holds in front. */
  const activate = useCallback((key: string): void => {
    const state = activateTab(tabsNow.current, key);
    applyTabs(state);
    show(activeAddress(state));
  }, [applyTabs, show]);

  /** A press on a tab's close: the tab beside it comes forward when it was the one in front. */
  const close = useCallback((key: string): void => {
    const before = activeAddress(tabsNow.current);
    const state = closeTab(tabsNow.current, key);
    applyTabs(state);
    if (activeAddress(state) !== before) show(activeAddress(state));
  }, [applyTabs, show]);

  // The window's own moves — the back and forward buttons, a link the browser followed: the tab that holds that page
  // comes forward, else the tab in front names it.
  useEffect(() => {
    const follow = (): void => {
      const address = window.location.pathname.slice(base.length) + window.location.search + window.location.hash;
      const state = followWindow(tabsNow.current, address);
      applyTabs(state);
      const shown = activeAddress(state);
      if (shown !== address) window.history.pushState({}, '', base + shown);
      setPath(shown);
    };
    window.addEventListener('popstate', follow);
    return () => { window.removeEventListener('popstate', follow); };
  }, [applyTabs, base]);

  // A page's address that moved without its route moving — a filter's press, a menu press that clears the slice, a Back
  // within one page — is the page's own state: the answer stands, and the page that keeps that state follows it (ALX-3122).
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(ADDRESS_EVENT, { detail: path }));
  }, [path]);

  const frameKey = `${language}\u0000${String(ready)}`;
  const queueBootstrap = usePageRead(frameKey);
  const queueNavigation = usePageRead(frameKey);
  const loadBootstrap = useCallback((background = false): void => {
    if (!catalogueReady || !streamOpened) return;
    queueBootstrap(async (signal) => {
      if (!isCatalogueGateOpen()) return;
      const startedEpoch = currentPublicationEpoch();
      const request = ++navigationRequest.current;
      const read = await readBootstrap(base, language, signal);
      if (signal.aborted || startedEpoch !== currentPublicationEpoch() || read.offline === true || read.publication !== undefined) return;
      if (read.bootstrap === undefined) {
        if (background) { setRefreshFailed(true); return; }
        setNoManifest((read.codes ?? []).includes('NO_MANIFEST'));
        setFailure({ message: read.message ?? 'the bootstrap could not be read' });
        return;
      }
      bootstrapVersion.current += 1;
      bootstrappedFor.current = frameKey;
      setNoManifest(false);
      setRefreshFailed(false);
      setBootstrap(read.bootstrap);
      if (request === navigationRequest.current) {
        setFailedNavigation(null);
        setNavigation(read.navigation ?? null);
      }
      setLastDataAt(Date.now());
      await adoptProductLanguage(read.bootstrap.language);
    });
  }, [base, catalogueReady, frameKey, language, queueBootstrap, streamOpened]);

  const refreshNavigation = useCallback((): void => {
    if (!catalogueReady || !streamOpened) return;
    queueNavigation(async (signal) => {
      if (!isCatalogueGateOpen()) return;
      const startedEpoch = currentPublicationEpoch();
      const request = ++navigationRequest.current;
      const read = await readNavigation(base, language, signal);
      if (signal.aborted || request !== navigationRequest.current || startedEpoch !== currentPublicationEpoch()) return;
      if (read.publication !== undefined) return;
      if (read.offline === true || read.navigation === undefined) {
        setFailedNavigation(frameKey);
        return;
      }
      setFailedNavigation(null);
      setNavigation(read.navigation);
      setLastDataAt(Date.now());
    });
  }, [base, catalogueReady, frameKey, language, queueNavigation, streamOpened]);

  // The probe that lifts the calm state: `/api/product` confirms connectivity, then `/api/status` confirms catalogue readiness.
  useEffect(() => setConnectionProbe(async () => {
    const answer = await withSpan('net.fetch', { 'http.method': 'GET', 'http.url': `${base}/api/product` }, async (span) => {
      const held = await fetch(`${base}/api/product`, { credentials: 'same-origin', cache: 'no-store' });
      span.setAttribute('http.status', held.status);
      return held;
    });
    if (answer.ok) await refreshFillStatus(base);
    else if (answer.status === 503) reportOffline('starting');
    else if (answer.status === 502 || answer.status === 504) {
      if (await timeoutRefusalOf(answer) === undefined) reportOffline();
    }
    else if (answer.status >= 500) throw new Error(`the server answered ${String(answer.status)}`);
  }), [base]);

  // A returned server or newly ready catalogue reads the bootstrap once per transition.
  const bootstrapTrigger = `${base}\u0000${frameKey}\u0000${String(connection.generation)}`;
  const lastBootstrapTrigger = useRef<string | null>(null);
  useEffect(() => {
    if (!catalogueReady || !streamOpened) {
      if (!ready) lastBootstrapTrigger.current = null;
      return;
    }
    if (lastBootstrapTrigger.current === bootstrapTrigger) return;
    lastBootstrapTrigger.current = bootstrapTrigger;
    loadBootstrap(loadedNow.current !== null);
  }, [bootstrapTrigger, catalogueReady, loadBootstrap, ready, streamOpened]);
  useEffect(() => {
    if (ready) return;
    bootstrappedFor.current = undefined;
    setStreamOpened(false);
  }, [ready]);

  // The saved role is the active role on every browser, not only in the first-visit dialog. A role changed on this page or
  // in Settings is applied by `applyRole` and, for the top bar's menu, saved back to the same file.
  useEffect(() => {
    if (savedRole.data === null || typeof savedRole.data.role !== 'string') return;
    setRole(savedRole.data.role);
    keepRole(savedRole.data.role);
  }, [savedRole.data]);

  const readKey = `${frameKey}\u0000${reader}\u0000${route}`;
  const queuePage = usePageRead(readKey);
  const latestAsk = useRef<{ key: string; composition: PageComposition; variables: Record<string, unknown> } | null>(null);
  const staleStructure = useRef<string | null>(null);
  const failedPage = useRef<string | null>(null);
  useLayoutEffect(() => {
    latestAsk.current = null;
    staleStructure.current = null;
    failedPage.current = null;
    setRefreshFailed(false);
    setUpdated(0);
    setBusy(false);
  }, [readKey]);

  const ask = useCallback((composition: PageComposition, variables: Record<string, unknown>, requestedInBackground: boolean): void => {
    if (!catalogueReady) return;
    latestAsk.current = { key: readKey, composition, variables };
    queuePage(async (signal, background) => {
      if (!isCatalogueGateOpen()) return;
      const startedEpoch = currentPublicationEpoch();
      if (!background) setBusy(true);
      const answer = await postQuery<Record<string, unknown>>(base, composition.operation, variables, signal);
      if (signal.aborted) return;
      if (!background) setBusy(false);
      if (latestAsk.current?.variables !== variables || startedEpoch !== currentPublicationEpoch()) return;
      if (answer.offline === true) { failedPage.current = readKey; return; }
      if (answer.publication !== undefined) return;
      if (answer.errors.length > 0) {
        if (codesOf(answer.errors).includes(STALE_STRUCTURE) && staleStructure.current !== readKey) {
          staleStructure.current = readKey;
          loadBootstrap(background);
          return;
        }
        if (background) {
          failedPage.current = readKey;
          setRefreshFailed(true);
        } else {
          setFailure({ address: route, message: answer.errors.map((error) => error.message).join('; ') });
        }
        return;
      }
      staleStructure.current = null;
      failedPage.current = null;
      setRefreshFailed(false);
      setLastDataAt(Date.now());
      if (background) setUpdated(count => count + 1);
      const subject = address.home ? bootstrap?.home?.id : address.page.id;
      const data = splitResponse(composition, answer.data ?? {});
      const header = composition.sections.find(section => section.component === 'header');
      const missing = address.page.id !== undefined && header !== undefined && data[header.id] === null;
      setFailure(missing ? { address: route, message: t('authored.missingEntity') } : null);
      setLoaded({ composition, variables, data, address: route, reader, missing, ...(subject === undefined ? {} : { subject }) });
    }, requestedInBackground);
  }, [address, base, bootstrap, catalogueReady, loadBootstrap, queuePage, readKey, reader, route, t]);

  // One page view, one operation: the page is composed from the bootstrap and the address, then asked once.
  const compositionKey = `${String(ready && streamOpened)}\u0000${language}\u0000${role}\u0000${route}\u0000${bootstrap?.structureRevision ?? ''}\u0000${String(bootstrapVersion.current)}`;
  useEffect(() => {
    if (bootstrap === null || !catalogueReady || !streamOpened || bootstrappedFor.current !== frameKey) return;
    if (address.unknown) {
      setFailure({ address: route, message: `no page stands at ${window.location.pathname}` });
      setLoaded(null);
      return;
    }
    // The kit is the frame's own page: it draws its review surface and asks the graph for nothing.
    if (address.frame !== null) {
      setFailure(null);
      setLoaded(null);
      return;
    }
    const composition = composePage(bootstrap, { ...address.page, lang: language, role });
    // The address this page answers for, its subject included: a held page names its own entity, never the address in front
    // (ALX-3440, defect 1).
    const subject = address.home ? bootstrap?.home?.id : address.page.id;
    const held = { ...(subject === undefined ? {} : { subject }) };
    // A template the product's files could not be read as is: the page still stands, and names what its template's
    // findings are instead of being replaced by them (madarch-64o5.134).
    if (composition.findings.length > 0) {
      setFailure(null);
      setLoaded({ composition, variables: composition.variables, data: {}, address: route, reader, findings: composition.findings, ...held });
      return;
    }
    // A page whose sections ask the graph nothing (`fill`, `run`) is drawn from the command reads alone: it sends no
    // empty operation, and the page's own components make their requests.
    if (composition.operation === '') {
      setFailure(null);
      setBusy(false);
      setLoaded({ composition, variables: composition.variables, data: {}, address: route, reader, ...held });
      return;
    }
    const heldAsk = latestAsk.current;
    const background = loadedNow.current?.address === route && loadedNow.current.reader === reader;
    const previous = heldAsk?.key === readKey ? heldAsk.variables : background ? loadedNow.current?.variables : undefined;
    ask(composition, { ...composition.variables, ...carriedOf(composition, previous ?? {}) }, background);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [compositionKey]);

  const reload = useCallback((variables: Record<string, unknown>): void => {
    if (loaded === null) return;
    // A reload is the page's own, so it is bound to the address in front: while an answer for that address walks, its ask
    // is the page's answer, and a notice must not re-ask the page the reader left — that request would drop the answer in
    // front and its own address lies elsewhere, leaving the page on its shapes for good (ALX-2621, finding 1).
    if (loaded.address !== route || loaded.reader !== reader) return;
    // A page whose sections ask the graph nothing (`fill`, `run`) is drawn from its own components' command reads: a
    // reload would send an empty operation, which the server refuses and the frame would show over the page (the review
    // of ALX-2200, finding 4). The page's sections read again through their own stream listener.
    if (loaded.composition.operation === '') return;
    const held = latestAsk.current?.key === readKey ? latestAsk.current : loaded;
    const merged = { ...held.variables, ...variables };
    // A key set to null drops the variable, as the connection's own default asks.
    for (const [key, value] of Object.entries(variables)) if (value === null) delete merged[key];
    ask(held.composition, merged, false);
  }, [ask, loaded, readKey, reader, route]);

  const refreshPage = useCallback((): void => {
    const held = latestAsk.current;
    if (held?.key !== readKey) return;
    staleStructure.current = null;
    failedPage.current = null;
    ask(held.composition, held.variables, true);
  }, [ask, readKey]);

  const lastRecovery = useRef({ generation: connection.generation, recovery: connection.recovery });
  useEffect(() => {
    const previous = lastRecovery.current;
    if (previous.recovery === connection.recovery) return;
    if (!catalogueReady || !streamOpened) return;
    lastRecovery.current = { generation: connection.generation, recovery: connection.recovery };
    // An HTTP recovery already queues a bootstrap read, which also reads the navigation.
    if (connection.generation !== previous.generation) return;
    if (failedNavigation === frameKey) refreshNavigation();
    if (failedPage.current === readKey) refreshPage();
  }, [catalogueReady, connection.generation, connection.recovery, failedNavigation, frameKey, readKey, refreshNavigation, refreshPage, streamOpened]);

  const replyToNotice = useCallback((notice: ChangeNotice): void => {
    const unknown = notice.moved === undefined && notice.kinds === undefined && notice.structure !== true;
    const catalogue = !unknown && noticeMoves(notice, 'catalogue');
    const fact = !unknown && noticeMoves(notice, 'fact');
    if (unknown || catalogue || fact) problems.reload();
    const kinds = notice.kinds;
    const shows = pageKinds.current;
    const whole = kinds !== undefined && kinds.length > 0 && notice.fact !== undefined;
    const pictureMoved = !whole || shows.size === 0 || kinds.some((kind) => shows.has(kind));
    if (unknown || catalogue || (fact && pictureMoved)) setDiagramRevision(notice.revision);
    if (catalogue) {
      loadBootstrap(loadedNow.current !== null);
      return;
    }
    if (fact && kinds !== undefined && kinds.length > 0) {
      setChangedKinds((held) => new Set([...held, ...kinds]));
      if (highlightTimer.current !== undefined) clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => {
        highlightTimer.current = undefined;
        setChangedKinds(new Set());
      }, 2000);
    }
    if (fact) refreshNavigation();
    if (unknown || (fact && !['run', 'runs', 'prepare'].includes(address.page.template ?? ''))) {
      refreshPage();
    }
  }, [address.page.template, loadBootstrap, problems.reload, refreshNavigation, refreshPage]);

  // The first snapshot arrives after the server starts listening, so a commit before subscription is in the first read.
  useChangeStream(base, replyToNotice, ready, () => { setStreamOpened(true); });
  useEffect(() => () => { if (highlightTimer.current !== undefined) clearTimeout(highlightTimer.current); }, []);

  const scroll = useRef<HTMLDivElement>(null);
  const hasFrame = bootstrap !== null;
  useEffect(() => {
    const container = scroll.current;
    if (!hasFrame || container === null) return;
    let focused: Element | null = null;
    const rememberFocus = (event: FocusEvent): void => {
      const content = container.querySelector('[data-testid="page-content"]');
      focused = event.target instanceof Element && content?.contains(event.target) ? event.target : null;
    };
    const observer = new MutationObserver(() => {
      if (focused === null || focused.isConnected) return;
      focused = null;
      const active = document.activeElement;
      if (active !== document.body && active?.isConnected) return;
      container.querySelector<HTMLElement>('main')?.focus({ preventScroll: true });
    });
    document.addEventListener('focusin', rememberFocus);
    observer.observe(container, { childList: true, subtree: true });
    return () => {
      document.removeEventListener('focusin', rememberFocus);
      observer.disconnect();
    };
  }, [hasFrame, route]);

  const productName = identity.data?.name ?? navigation?.product ?? null;
  const applyRole = useCallback((next: string): void => { setRole(next); keepRole(next); }, []);
  const chooseRole = useCallback((next: string): void => { applyRole(next); void saveReaderRole(base, next).catch(() => undefined); }, [applyRole, base]);
  const section: FramePage | null = address.frame;
  // The catalogue's selection mode, as the address in front holds it (ALX-3148, items 2 and 3): the page's own state, so
  // the frame follows it on every address move rather than through the variables the page was first composed with.
  const choosing = address.page.template === 'catalogue' && address.page.params?.['select'] === '1';
  // A page whose answer walks while another page stands (ALX-3148, item 1): the frame holds the page it shows — its data
  // and the context it was drawn with, so a quick answer never flickers and the page never turns half over (ALX-3440,
  // defect 1) — and states a longer wait with the strip. The wait is the answer's own life: it begins when the page asks
  // the graph and ends with the answer, a failure included, so a page an answer could not replace is never left under a
  // strip that says it is still on its way (ALX-3440, defect 2).
  const walking = loaded !== null && loaded.address !== route && busy && !connection.offline;
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (!walking) { setWaited(false); return; }
    const timer = setTimeout(() => { setWaited(true); }, LOADING_HOLD_MS);
    return () => { clearTimeout(timer); };
  }, [walking, route, reader]);
  // The page's own name when the address names a frame page or a template page; an entity's page trails its kind.
  const pageName = address.home ? t('knowledge.home') : section !== null ? frameWord(section, t) : templateTask(address.page.template, t);
  // The failure the page in front states: the whole frame's, or the one an answer for this very address named. An answer
  // for an address the reader has left says nothing here (ALX-2621, finding 1).
  const shownFailure = failure !== null && (failure.address === undefined || failure.address === route) ? failure.message : null;
  // The tab's name: the product on its home, the page's own title once its answer stands, else the page's frame word.
  // The page's own name is read from the answer that stands for the address in front, never from the last page's.
  const loadedTitle = loaded === null || loaded.address !== route ? null : pageTitleOf(loaded.composition, loaded.data, language, loaded.variables);
  const knownTitle = address.home ? productName : loadedTitle ?? pageName;
  // A page names its tab when its name is known: an entity's tab says «Loading…» until the page stands, then its title.
  useEffect(() => {
    if (knownTitle === null) return;
    applyTabs(titleTab(tabsNow.current, tabsNow.current.active, knownTitle));
  }, [applyTabs, knownTitle, route]);
  // The document says the language the reader reads and names the page beside the product, as the browser's tab shows them.
  useEffect(() => {
    document.documentElement.lang = language;
    const product = productName ?? navigation?.product ?? 'madarch';
    document.title = knownTitle === null || knownTitle === product
      ? t('knowledge.title', { product })
      : t('knowledge.titleOf', { page: knownTitle, product });
  }, [knownTitle, language, navigation?.product, productName, t]);
  // This machine's plugin isolation is read here, once, beside the role: a page that offers the isolation choice reads
  // it from the runtime instead of asking the settings route for itself.
  const machine = savedRole.data === null ? undefined : { pluginIsolation: savedRole.data.pluginIsolation ?? null, pluginsUnconfined: savedRole.data.pluginsUnconfined, reload: savedRole.reload };
  const runtime: PageRuntime = { base, language, busy, variables: loaded?.variables ?? {}, product: productName, navigation, pageName, role, open, reload, quiet, subject: loaded?.subject ?? (address.home ? bootstrap?.home?.id : address.page.id), diagramRevision, onRole: applyRole, changedKinds, choosing, ...(loaded?.findings === undefined ? {} : { findings: loaded.findings }), ...(machine === undefined ? {} : { machine }) };
  const here = `/${path.split('?')[0] ?? ''}`;
  const tasks = { home: address.home, frame: section };
  // The groups the reader's role lists first (decision 0031), as the product's manifest declares them.
  const leads = bootstrap?.roleLeads.find((one) => one.role === role)?.lead ?? [];
  const navigationPanel = (after: () => void): ReactElement => (
    <FrameNavigation
      navigation={navigation}
      base={base}
      path={here}
      open={(next, options) => { open(next, options); after(); }}
      tasks={tasks}
      role={role}
      leads={leads}
      problemsOpen={problems.data?.open ?? null}
      grown={grown}
      changed={changedKinds}
    />
  );
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  // A product that has no kinds manifest has no graph to ask: the frame names the file and the guide that writes one,
  // instead of the failure the empty catalogue would raise (madarch-64o5.133).
  if (bootstrap === null && !connection.offline && noManifest) {
    return (
      <ShellError>
        <MissingManifest product={identity.data?.name ?? null} status={null} />
      </ShellError>
    );
  }
  // The graph could not be read at all, the server cannot be reached, or the catalogue is being published: the frame
  // says so instead of a page.
  const frameFailure = failure !== null && failure.address === undefined ? failure.message : statusError;
  if (bootstrap === null && (frameFailure !== null || connection.offline || publication !== null)) {
    return (
      <ShellError>
        {connection.offline
          ? <ConnectionBanner lastDataAt={lastDataAt} />
          : publication !== null
            ? <PublicationNote publication={publication} />
            : <Paragraph role="alert" data-testid="wiki-error">{frameFailure}</Paragraph>}
      </ShellError>
    );
  }
  // The first read: the frame stands with its shapes, and nothing of the product is drawn yet.
  if (bootstrap === null) {
    return (
      <Stack layout={STACK_LAYOUT.shell} data-testid="wiki-loading">
        <ShellToolbarLoading />
        <ShellRow>
          <ShellSidebar loading aria-hidden="true"><ShellNavigationLoading /></ShellSidebar>
          <ShellMain>
            <ShellScroll data-testid="shell-content">
              <ShellDocument>
                <ShellContent>
                  <PageLoading label={t('common.pageLoading')} />
                </ShellContent>
              </ShellDocument>
            </ShellScroll>
          </ShellMain>
        </ShellRow>
      </Stack>
    );
  }
  // Every page is the product's answer: the templates it holds compose it (decision 0036, sections 6 and 7). The kit
  // alone is the frame's own page — its review surface (decision 0020) — and no second page is written here.
  const page = section === null ? null : <KitPage />;
  return (
    <TooltipProvider delayDuration={200} skipDelayDuration={100}>
      <RoleFirstVisit base={base} onChosen={applyRole} />
      <Stack layout={STACK_LAYOUT.shell} data-testid="wiki-app">
        <ShellFixed data-testid="shell-fixed">
          <FrameToolbar
            base={base}
            language={language}
            role={role}
            roles={bootstrap.roles}
            navigation={navigation}
            busy={busy}
            menu={<PhoneNavigation open={menuOpen} onOpenChange={setMenuOpen}>{navigationPanel(() => { setMenuOpen(false); })}</PhoneNavigation>}
            open={open}
            run={liveRun}
            products={products.data?.products ?? null}
            productName={productName}
            revision={bootstrap.structureRevision}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => { setSidebarCollapsed((collapsed) => !collapsed); }}
            currentProduct={servedFolderOf(base) ?? products.data?.current ?? null}
            onLanguage={(next) => { void setWikiLanguage(next); }}
            onRole={chooseRole}
            onReload={() => { void loadBootstrap(); }}
          />
        </ShellFixed>
        <ShellRow>
          <ShellSidebar id="app-nav" aria-label={t('navigation.aria')} hidden={sidebarCollapsed}>
            <Stack layout={STACK_LAYOUT.navigation}>{navigationPanel(() => undefined)}</Stack>
          </ShellSidebar>
          <ShellMain>
            <PageTabs tabs={tabs.tabs} active={tabs.active} activate={activate} close={close} />
            <ShellRow>
              <PageLoadingStrip active={walking && waited} label={t('common.pageLoading')} />
              <ShellScroll data-testid="shell-content" ref={scroll}>
                <ShellDocument>
                  <ShellContent data-testid="wiki-main" tabIndex={-1}>
                    <ConnectionBanner lastDataAt={lastDataAt} refreshFailed={refreshFailed || failedNavigation === frameKey} />
                    <ShellUpdate count={updated} label={t('connection.updated')} />
                    {publication === null || connection.offline ? null : <PublicationNote publication={publication} />}
                    {shownFailure === null ? null : (
                      <Alert variant="problem" space={{ bottom: 4 }} data-testid="wiki-error">
                        <AlertDescription>{shownFailure}</AlertDescription>
                      </Alert>
                    )}
                    <Stack layout={connection.offline ? 'stalePageContent' : 'pageContent'} data-testid="page-content" data-stale={connection.offline ? 'true' : 'false'}>
                      {section === null ? null : <PageBreadcrumb label={t('knowledge.breadcrumb')} items={[{ label: frameWord(section, t) }]} />}
                      {page}
                      {/* The body is the answer of the address in front; while that answer walks, the frame keeps the page it shows —
                          the owner's rule of ALX-3148, item 1, which supersedes ALX-2610's flow C — and quiets it once the strip
                          states the wait. A server that cannot be reached is the frame's own calm state, which keeps the last page
                          the reader saw, dimmed and dated. */}
                      {loaded === null
                        ? (page === null && shownFailure === null ? <PageLoading label={t('common.pageLoading')} /> : null)
                        : loaded.missing === true ? null
                          : (
                            <ChangeStreamEnabled.Provider value={ready}>
                              <CommandReadGateContext.Provider value={catalogueReady && streamOpened}>
                                <PageView composition={loaded.composition} data={loaded.data} runtime={runtime} />
                              </CommandReadGateContext.Provider>
                            </ChangeStreamEnabled.Provider>
                          )}
                    </Stack>
                  </ShellContent>
                </ShellDocument>
              </ShellScroll>
            </ShellRow>
          </ShellMain>
        </ShellRow>
      </Stack>
    </TooltipProvider>
  );
}

/**
 * The catalogue's own state (decision 0036, section 8): while the product's catalogue is being published, and when it
 * could not be, the frame says so in the reader's language instead of drawing a page over nothing.
 */
function PublicationNote({ publication }: { readonly publication: PublicationState }): ReactElement {
  const { t } = useTranslation();
  const pending = publication.status === 'pending';
  return (
    <Alert
      variant="problem"
      space={{ bottom: 4 }}
      role={pending ? 'status' : 'alert'}
      data-publication={publication.status}
      data-testid="publication-note"
    >
      <AlertDescription>
        {pending ? t('knowledge.publishing') : t('knowledge.publishingFailed', { message: publication.message ?? '' })}
      </AlertDescription>
    </Alert>
  );
}
