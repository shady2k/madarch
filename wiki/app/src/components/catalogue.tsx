/**
 * The entity catalogue (the design change of madarch-64o5.71; the master-detail page of ALX-3088): every kind the product
 * declares, read by default, with a visible way into an explicit selection mode. A kind's definition, its entity count and
 * whether the product holds it are separate signs; the fill method comes from the server's plan. Selection is explicit:
 * only a kind the product holds is selectable, the prerequisites the server adds are marked «Нужно для X» and cannot be
 * dropped while their dependant stays, and the short bottom bar leads to the preparation panel.
 *
 * The catalogue's own index (ALX-3059) is the section's query: the product's published declarations, so every kind the
 * product declares stands here, including the kinds available to connect that the left menu leaves out. The plan completes
 * the rows and never blocks them: without it the ordinary filters keep working and the fill filter says its data is
 * unavailable.
 *
 * The page a reader meets (ALX-3088) is the master-detail layout of `ui/master-detail`: one panel of filters across the
 * width, the areas of the catalogue at its left and, on the right, the kinds of the chosen area as dense rows. In «Все
 * области» the areas stand collapsed — nothing mounts five hundred rows until the reader opens an area or searches for a
 * kind — and the counters state the kinds the filters leave, never the rows the page happens to mount. The filter slice
 * lives in the address, so a Back or a reload returns to the same filters.
 */
import { Fragment, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Checkbox } from './ui/checkbox.js';
import { facetForGroup, facetWord } from './ui/facets.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { Input } from './ui/input.js';
import { MasterDetail, rovingFocus, type MasterDetailGroup } from './ui/master-detail.js';
import { usePageAction } from './ui/page-actions.js';
import { Skeleton } from './ui/skeleton.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { Toggle } from './ui/toggle.js';
import { FieldLabel, InlineGroup, Paragraph, SectionTitle, SmallTitle, Stack, Text, TextLink } from './ui/typography.js';
import { readFillPlan, useCommandRead, useScopedChange, type FillPlanError, type FillPlanView, type FillRunSummary } from './command.js';
import { fetchFillRuns } from '../client.js';
import { fieldLabel, filledBy, planKindOf } from './plan-words.js';
import { PluginNames } from './plugin-names.js';
import { CATALOGUE_KIND } from '../../../../src/page-contract/index.js';
import { ADDRESS_EVENT, catalogueChoiceOf, catalogueFiltersOf, entityAddress, prepareAddress, withCatalogueSlice } from '../address.js';
import { catalogueAreas, OTHER_AREA, type Area, type CatalogueIndex, type IndexKind } from './catalogue-areas.js';
import type { SectionContext } from './types.js';

const lower = (text: string, language: string): string => text.toLocaleLowerCase(language);

/** The kinds two lists name, whatever order they were pressed in. */
const sameKinds = (held: ReadonlySet<string>, keys: readonly string[]): boolean =>
  held.size === keys.length && keys.every((key) => held.has(key));

function kindLabel(index: CatalogueIndex | null, kind: string): string | undefined {
  return index?.kinds.find((one) => one.key === kind)?.many;
}

/** The group a kind's request belongs to, for the «Выбрать N» reach: only the kinds the product holds are selectable. */
function groupCheck(visible: readonly IndexKind[], active: ReadonlySet<string>): { all: boolean; some: boolean; count: number } {
  const selectable = visible.filter((kind) => kind.inProduct);
  const on = selectable.filter((kind) => active.has(kind.key)).length;
  return { all: selectable.length > 0 && on === selectable.length, some: on > 0 && on < selectable.length, count: selectable.length };
}

/** What one kind's fill stands as: nothing the graph holds of it, records it holds, or a fill that did not finish it. */
type KindState = 'never' | 'filled' | 'failed';

/**
 * The kinds the newest runs left failed (madarch-64o5.133): the newest run that reached a kind decides it, and only a
 * failed or cancelled unit says the fill did not finish the kind. A kind the newest run never reached, or reached while
 * waiting or running, keeps the graph's own verdict.
 */
function failedKinds(runs: readonly FillRunSummary[]): Set<string> {
  const seen = new Set<string>();
  const failed = new Set<string>();
  for (const run of runs) {
    for (const group of run.groups) {
      if (seen.has(group.kind)) continue;
      seen.add(group.kind);
      if (group.phase === 'failed' || group.phase === 'cancelled') failed.add(group.kind);
    }
  }
  return failed;
}

/** One kind's state: a failed fill first, then whether the graph holds any record of the kind at all. */
const stateOf = (kind: IndexKind, failed: ReadonlySet<string>): KindState =>
  failed.has(kind.key) ? 'failed' : kind.count > 0 ? 'filled' : 'never';

const facetOfKind = (kind: IndexKind) => facetForGroup(kind.group);

const sectionId = (key: string): string => `catalogue-section-${encodeURIComponent(key)}`;

const searchOf = (): string => (typeof window === 'undefined' ? '' : window.location.search);

export function CatalogueSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t, i18n } = useTranslation();
  const descriptionId = useId();
  const language = (context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en');
  const index = (context.data ?? null) as CatalogueIndex | null;
  const indexKinds = index?.kinds ?? [];
  const base = context.base;
  const initialKinds = typeof context.variables['kinds'] === 'string' ? context.variables['kinds'] : '';
  // The filter slice is the address's (ALX-3088): a reload and a Back open the page with the filters it was left at.
  const opened = catalogueFiltersOf(searchOf());
  // Only a kind the product holds is selectable, and only a connected kind reaches the plan: a kind available to connect
  // is listed and filtered like every other, but it is no goal of a fill (ALX-3059).
  const connected = useMemo(() => new Set((index?.kinds ?? []).filter((kind) => kind.inProduct).map((kind) => kind.key)), [index]);
  const onlyConnected = (ids: Iterable<string>): Set<string> => new Set([...ids].filter((id) => connected.has(id)));
  const [selecting, setSelecting] = useState(context.variables['select'] === '1');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialKinds.split(',').filter((kind) => kind !== '')));
  const lastKinds = useRef(initialKinds);
  const lastSelect = useRef(context.variables['select'] === '1');
  const [search, setSearch] = useState(opened.q);
  const [area, setArea] = useState(opened.area);
  const [taken, setTaken] = useState(opened.taken);
  const [fill, setFill] = useState(opened.fill);
  const [onlyRecords, setOnlyRecords] = useState(opened.records);
  const [onlySelected, setOnlySelected] = useState(false);
  const [openedAreas, setOpenedAreas] = useState<ReadonlySet<string>>(() => new Set());
  // The row the keyboard stands on: one tab stop per table, so a reader walks the rows with the arrows (ALX-3097).
  const [activeRow, setActiveRow] = useState<string | null>(null);
  // The tree of areas and the area of every kind, built once per index slice rather than inside the render (ALX-3096).
  const structure = useMemo(() => catalogueAreas(index, language), [index, language]);
  const areaOfKind = structure.areaOfKind;
  const allKinds = useMemo(() => [...connected].sort(), [connected]);
  const allKey = allKinds.join(',');
  const allRead = useCommandRead<{ plan: FillPlanView }>(`catalogue-plan:${allKey}`, (signal) => readFillPlan(base, allKinds, signal), allKinds.length > 0);
  const selection = [...onlyConnected(selected)].sort();
  const selectedKey = selection.join(',');
  const planRead = useCommandRead<{ plan: FillPlanView }>(`catalogue-selection:${selectedKey}`, (signal) => readFillPlan(base, selection, signal), selecting && selection.length > 0);
  const allPlan = allRead.data?.plan;
  const selectionPlan = selection.length === 0 ? undefined : planRead.data?.plan;
  // The fill's own record of each kind: the newest run that reached a kind says whether a fill left it failed, and the
  // graph's count says whether it holds anything of the kind (madarch-64o5.133). The runs are read through the one
  // read API, as the rest of the page's data is (madarch-64o5.136 restore).
  const runs = useCommandRead('fill-runs', (signal) => fetchFillRuns(context.base, signal));
  useScopedChange(context.base, runs.reload, 'catalogue', 'run');
  useScopedChange(context.base, () => { allRead.reload(); planRead.reload(); }, 'catalogue', 'fact');
  const failed = failedKinds(runs.data?.runs ?? []);

  // A new address (the kind page's «Изменить состав», a reload, a Back) resets the mode, the explicit selection and the
  // filters it names. A kind the address names that the product does not hold is no goal of a fill: the plan and the
  // address read `selection`, which keeps the kinds the product holds (ALX-3059).
  useEffect(() => {
    const incoming = typeof context.variables['kinds'] === 'string' ? context.variables['kinds'] : '';
    const mode = context.variables['select'] === '1';
    if (incoming !== lastKinds.current || mode !== lastSelect.current) {
      lastKinds.current = incoming;
      lastSelect.current = mode;
      setSelecting(mode);
      setSelected(new Set(incoming.split(',').filter((kind) => kind !== '')));
    }
    const here = catalogueFiltersOf(searchOf());
    setSearch((held) => (held === here.q ? held : here.q));
    setArea((held) => (held === here.area ? held : here.area));
    setTaken((held) => (held === here.taken ? held : here.taken));
    setFill((held) => (held === here.fill ? held : here.fill));
    setOnlyRecords((held) => (held === here.records ? held : here.records));
  }, [context.variables]);

  // The address moved under the page without its route moving — a Back, a reload's neighbour, a menu press that clears the
  // slice, a kind's press, a filter's own press — and everything the page's state owns follows it (ALX-3148, item 2): the
  // selection mode and the kinds it names beside the filters. The answer stands: none of these is a read.
  useEffect(() => {
    const follow = (): void => {
      const choice = catalogueChoiceOf(searchOf());
      lastSelect.current = choice.select;
      lastKinds.current = choice.kinds.join(',');
      setSelecting((held) => (held === choice.select ? held : choice.select));
      setSelected((held) => (sameKinds(held, choice.kinds) ? held : new Set(choice.kinds)));
      const here = catalogueFiltersOf(searchOf());
      setSearch((held) => (held === here.q ? held : here.q));
      setArea((held) => (held === here.area ? held : here.area));
      setTaken((held) => (held === here.taken ? held : here.taken));
      setFill((held) => (held === here.fill ? held : here.fill));
      setOnlyRecords((held) => (held === here.records ? held : here.records));
    };
    window.addEventListener(ADDRESS_EVENT, follow);
    window.addEventListener('popstate', follow);
    return () => { window.removeEventListener(ADDRESS_EVENT, follow); window.removeEventListener('popstate', follow); };
  }, []);

  const added = new Map<string, string>();
  for (const entry of selectionPlan?.added ?? []) added.set(entry.kind, entry.neededBy);
  const active = new Set([...selection, ...added.keys()]);
  const errors = new Map((allPlan?.errors ?? []).map((error) => [error.kind, error]));
  /** The slice the address carries: every filter and the selection land in one address, so a press never drops the other. */
  const slice = { q: search, area, taken, fill, records: onlyRecords };
  /** The address in front, as the app spells it: the path it stands at, with the folder this wiki is served under taken away. */
  const hereAddress = (): string => {
    const pathname = typeof window === 'undefined' ? '' : window.location.pathname;
    const path = base !== '' && pathname.startsWith(base) ? pathname.slice(base.length) : pathname;
    return `${path}${searchOf()}`;
  };
  const sync = (next: ReadonlySet<string>, mode = selecting, held = slice): void => {
    // The slice is written over the address in front (ALX-3122): the page keeps the path it stands at — the old `/p/fill`
    // entry point as readily as `/p/catalogue` — and every parameter the slice does not own, a reader's `lang` and `role`
    // among them, so a press of a filter never moves the route a reader stands on.
    const address = withCatalogueSlice(hereAddress(), { select: mode, kinds: mode ? [...next] : [], ...held });
    // The address is the page's own state: the frame writes it and keeps the tab in front in step, and the page goes on
    // drawing the kinds it has just filtered — no reload, no re-ask, no lost focus. A page rendered outside the frame (a
    // section on its own) writes the address itself.
    if (context.quiet !== undefined) { context.quiet(`${base}${address}`); return; }
    try { window.history.replaceState({}, '', `${base}${address}`); } catch { /* a browser that refuses history keeps the page */ }
  };
  /** A filter's press: the page's state, then the address that states it. */
  const filter = (next: { readonly q?: string; readonly area?: string; readonly taken?: string; readonly fill?: string; readonly records?: boolean }): void => {
    const merged = { ...slice, ...next };
    if (next.q !== undefined) { setSearch(next.q); }
    if (next.area !== undefined) { setArea(next.area); }
    if (next.taken !== undefined) { setTaken(next.taken); }
    if (next.fill !== undefined) { setFill(next.fill); }
    if (next.records !== undefined) { setOnlyRecords(next.records); }
    // The address keeps the kinds it names: a filter's press never edits the reader's own list, the plan narrows it.
    sync(new Set(selected), selecting, merged);
  };
  const resetFilters = (): void => {
    setSearch('');
    setArea('');
    setTaken('any');
    setFill('any');
    setOnlyRecords(false);
    sync(new Set(selected), selecting, { q: '', area: '', taken: 'any', fill: 'any', records: false });
  };
  const enterSelection = (): void => {
    setSelecting(true);
    setOnlySelected(false);
    lastSelect.current = true;
    sync(new Set(selection), true);
  };
  const leaveSelection = (): void => {
    setSelecting(false);
    setOnlySelected(false);
    setSelected(new Set());
    lastSelect.current = false;
    lastKinds.current = '';
    sync(new Set(), false);
  };
  const updateSelection = (next: Set<string>): void => {
    setSelected(next);
    sync(next, true);
  };
  const toggle = (ids: readonly string[], add: boolean): void => {
    const next = new Set(selection);
    for (const id of ids) {
      if (!connected.has(id)) continue;
      if (add) next.add(id); else next.delete(id);
    }
    updateSelection(next);
  };

  const needle = lower(search.trim(), language);
  // The fill filter reads the plan: without an answer it hides nothing and says so, so a plan failure never empties the
  // catalogue (ALX-3059).
  const planKnown = allPlan !== undefined;
  /**
   * A kind's own match: the search, the product filter, the fill filter and «только с записями». The chosen area narrows
   * what stands at the right; it never narrows the counts the areas state, which are the matches inside each of them.
   */
  const matches = (kind: IndexKind): boolean => {
    if (needle !== '' && !lower(`${kind.one} ${kind.many} ${kind.definition ?? ''}`, language).includes(needle)) return false;
    if (taken === 'in' && !kind.inProduct) return false;
    if (taken === 'out' && kind.inProduct) return false;
    if (onlyRecords && kind.count === 0) return false;
    if (fill !== 'any' && planKnown) {
      const filled = filledBy(planKindOf(allPlan, kind.key));
      if (fill === 'plugins' && filled.plugins.length === 0) return false;
      if (fill === 'agent' && filled.agent.length === 0) return false;
    }
    if (selecting && onlySelected && !active.has(kind.key)) return false;
    return true;
  };
  // The counters read every declared kind the filters leave, never the rows the page mounted: the areas of «Все области»
  // stand collapsed, and their numbers still state what a search or a filter would find in them (ALX-3088). One walk of
  // the matches puts every kind in the area the tree names for it, so no area is counted twice and none is lost (ALX-3097).
  const matched = indexKinds.filter(matches);
  const matchedByArea = new Map<string, IndexKind[]>();
  for (const kind of matched) {
    const id = areaOfKind.get(kind.key) ?? OTHER_AREA;
    const held = matchedByArea.get(id);
    if (held === undefined) matchedByArea.set(id, [kind]); else held.push(kind);
  }
  const kindsInArea = (id: string): IndexKind[] => matchedByArea.get(id) ?? [];
  const countsOf = (kinds: readonly IndexKind[]): string =>
    `${t('knowledge.catalogueKinds', { count: kinds.length })}, ${t('knowledge.catalogueEntities', { count: kinds.reduce((sum, kind) => sum + kind.count, 0) })}`;
  const chosen = structure.areas.find((one) => one.id === area);
  const groups: MasterDetailGroup[] = structure.areas.map((one) => ({ id: one.id, label: one.id === OTHER_AREA ? t('knowledge.groupOther') : one.label, count: kindsInArea(one.id).length }));
  const shownKinds = chosen === undefined ? matched : kindsInArea(chosen.id);
  const shownRecords = shownKinds.reduce((sum, kind) => sum + kind.count, 0);
  const selectionActions = (
    <>
      <Button variant="ghost" size="default" onClick={() => updateSelection(new Set())} data-testid="catalogue-clear-selection">{t('catalogue.clearSelection')}</Button>
      <Button variant="ghost" size="default" onClick={() => toggle(shownKinds.map((kind) => kind.key), true)} data-testid="catalogue-select-all">{t('catalogue.selectAll')}</Button>
    </>
  );
  const linkOf = (kind: IndexKind): { href: string; page: string; onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => void } | null => {
    if (kind.entryId === null) return null;
    const page = entityAddress(CATALOGUE_KIND, kind.entryId);
    return { href: base + page, page, onClick: (event) => { event.preventDefault(); context.open(page); } };
  };

  const groupBox = (kinds: readonly IndexKind[]): ReactElement | null => {
    if (!selecting) return null;
    const box = groupCheck(kinds, active);
    if (box.count === 0) return null;
    return (
      <FieldLabel inline small muted pushed>
        <Checkbox
          checked={box.all ? true : box.some ? 'indeterminate' : false}
          onCheckedChange={() => toggle(kinds.filter((kind) => kind.inProduct && !added.has(kind.key)).map((kind) => kind.key), !box.all)}
          data-testid="catalogue-group-check"
        />
        {t('catalogue.selectGroup', { count: box.count })}
      </FieldLabel>
    );
  };

  /** One kind's fill: what the plan states of it and the run's verdict on its fields; nothing at all when it has neither. */
  const detailsOf = (kind: IndexKind): ReactElement | null => {
    const planKind = planKindOf(allPlan, kind.key);
    const filled = filledBy(planKind);
    const applicability = planKind?.applicability;
    const error: FillPlanError | undefined = errors.get(kind.key);
    // A kind the plan says nothing about — one available to connect, or every kind while the plan has not answered — has
    // no fill to describe: the page draws no press that opens an empty box under it (ALX-3097).
    if (applicability === undefined && !(kind.inProduct && (planKnown || error !== undefined))) return null;
    return (
      <TableRow data-testid="catalogue-kind-details" data-details-for={kind.key}>
        <TableCell colSpan={selecting ? 5 : 4}>
          <Disclosure small data-testid="catalogue-kind-details-press">
            <DisclosureSummary small muted>{t('catalogue.details')}</DisclosureSummary>
            <Stack gap={1} space={{ top: 1 }}>
              {applicability === undefined ? null : (
                <Stack gap={1} data-testid="catalogue-applicability">
                  <InlineGroup flush>
                    <Badge variant="outline" data-testid="catalogue-applicability-state">{t(`applicability.state.${applicability.state}`)}</Badge>
                    {applicability.contested ? <Badge variant="outline">{t('applicability.contested')}</Badge> : null}
                  </InlineGroup>
                  {applicability.state === 'not-searched' ? null : <Paragraph small tone="muted" wrap="anywhere" data-testid="catalogue-applicability-reason">{t('applicability.reason', { reason: applicability.reason })}</Paragraph>}
                  {applicability.ancestor === undefined ? null : <Paragraph small tone="muted" data-testid="catalogue-applicability-ancestor">{t('applicability.ancestor', { kind: kindLabel(index, applicability.ancestor) ?? applicability.ancestor })}</Paragraph>}
                </Stack>
              )}
              {/* The plan speaks for the kinds the product holds; a kind available to connect has no fill to describe. */}
              {!kind.inProduct ? null : (
                <>
                  {error !== undefined ? <Paragraph small data-testid="catalogue-fill-error">{error.plugin === undefined ? error.message : t('catalogue.errorPlugin', { plugin: error.plugin })}</Paragraph> : null}
                  {error === undefined && filled.plugins.length > 0 ? <Paragraph small tone="muted" data-testid="catalogue-fill-line">{t('catalogue.filledBy')} <PluginNames names={filled.plugins} plan={allPlan} language={language} /></Paragraph> : null}
                  {planKind?.agentOnly ? (
                    <Paragraph small tone="muted" data-testid="catalogue-agent-line">{t('catalogue.agentOnly')}</Paragraph>
                  ) : error === undefined && filled.agent.length > 0 ? (
                    <Paragraph small tone="muted" data-testid="catalogue-agent-line">{t('catalogue.agentFills', { fields: filled.agent.map((field) => fieldLabel(allPlan, kind.key, field, language)).join(', ') })}</Paragraph>
                  ) : null}
                  {planKnown && error === undefined && !planKind?.agentOnly && filled.plugins.length === 0 && filled.agent.length === 0 ? <Paragraph small tone="muted" data-testid="catalogue-no-fields">{t('catalogue.noFields')}</Paragraph> : null}
                </>
              )}
            </Stack>
          </Disclosure>
        </TableCell>
      </TableRow>
    );
  };

  /**
   * One kind as a dense row: its name, one line of description, its records and the state a fill left it in. The row the
   * keyboard stands on is the table's one tab stop, and the row itself answers Enter with the kind's page (ALX-3097).
   */
  const row = (kind: IndexKind, stripe: boolean, focusable: boolean): ReactElement => {
    const link = linkOf(kind);
    const state = stateOf(kind, failed);
    const facet = facetOfKind(kind);
    // The server computes the dependencies; one it added without the product holding it is marked on the row itself, where
    // a reader sees why the kind is out of reach without opening anything (ALX-3097).
    const needed = added.get(kind.key);
    const neededLabel = needed === undefined ? undefined : kindLabel(index, needed) ?? needed;
    return (
      <TableRow
        key={kind.key}
        data-testid="catalogue-kind"
        data-kind={kind.key}
        data-master-row
        data-stripe={stripe ? '1' : undefined}
        tabIndex={focusable ? 0 : -1}
        onFocus={() => { setActiveRow(kind.key); }}
        data-changed={context.changedKinds?.has(kind.key) ? 'true' : undefined}
      >
        {selecting ? (
          <TableCell data-column="select">
            {kind.inProduct ? (
              <Checkbox
                checked={active.has(kind.key)}
                disabled={added.has(kind.key)}
                aria-describedby={added.has(kind.key) ? `${descriptionId}-${kind.key}` : undefined}
                onCheckedChange={() => toggle([kind.key], !selection.includes(kind.key))}
                aria-label={kind.many}
                data-testid={`catalogue-kind-check-${kind.key}`}
              />
            ) : null}
          </TableCell>
        ) : null}
        <TableCell data-column="name">
          <InlineGroup flush align="baseline" gapX={2} gapY={1}>
            {link === null ? <Text emphasis>{kind.many}</Text> : <TextLink href={link.href} onClick={link.onClick} emphasis>{kind.many}</TextLink>}
            {facet === undefined ? null : <Badge variant={facet} data-testid="catalogue-kind-facet">{facetWord(facet, t)}</Badge>}
          </InlineGroup>
          {neededLabel === undefined ? null : (
            <Text small muted block id={`${descriptionId}-${kind.key}`} data-testid="catalogue-needed">{t('catalogue.neededFor', { kind: neededLabel })}</Text>
          )}
        </TableCell>
        <TableCell data-column="description">
          <Text small muted data-testid="catalogue-definition">{kind.definition}</Text>
        </TableCell>
        <TableCell numeric data-testid="catalogue-count">{new Intl.NumberFormat(language).format(kind.count)}</TableCell>
        <TableCell data-column="state">
          <InlineGroup flush gapX={2} gapY={1}>
            <Badge variant={state === 'failed' ? 'attention' : state === 'filled' ? 'code' : 'outline'} data-testid="catalogue-state" data-state={state}>{t(`knowledge.catalogueState.${state}`)}</Badge>
            {kind.inProduct
              ? <Badge variant="outline" data-testid="catalogue-taken">{t('catalogue.taken')}</Badge>
              : <Badge variant="outline" data-testid="catalogue-available">{t('catalogue.available')}</Badge>}
          </InlineGroup>
        </TableCell>
      </TableRow>
    );
  };

  /**
   * The kinds of one block: a header that names its columns, then the rows and the fill each stands behind a press. The
   * block's rows are one keyboard list: one tab stop, the arrow keys walking it, Enter opening the focused kind.
   */
  const kindTable = (kinds: readonly IndexKind[]): ReactElement => {
    const current = activeRow !== null && kinds.some((kind) => kind.key === activeRow) ? activeRow : kinds[0]?.key;
    const press = (event: ReactKeyboardEvent<HTMLTableElement>): void => {
      // A row answers Enter with its own page; a press inside it (a link, a checkbox, the details) keeps its Enter. The row
      // the keyboard stands on is the one the browser focused, the same one the arrow keys moved (ALX-3097).
      if (event.key === 'Enter') {
        const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const kind = kinds.find((one) => one.key === focused?.dataset['kind']);
        const link = kind === undefined ? null : linkOf(kind);
        if (link !== null) { event.preventDefault(); context.open(link.page); }
        return;
      }
      rovingFocus(event, '[data-master-row]');
    };
    return (
      <Table density="compact" data-testid="catalogue-kinds" onKeyDown={press}>
        <TableHeader>
          <TableRow>
            {selecting ? <TableHead data-column="select" aria-label={t('catalogue.select')} /> : null}
            <TableHead data-column="name">{t('knowledge.catalogueColKind')}</TableHead>
            <TableHead data-column="description">{t('knowledge.catalogueColAbout')}</TableHead>
            <TableHead numeric>{t('knowledge.catalogueColCount')}</TableHead>
            <TableHead data-column="state">{t('knowledge.catalogueColState')}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {kinds.map((kind, at) => (
            <Fragment key={kind.key}>{row(kind, at % 2 === 1, kind.key === current)}{detailsOf(kind)}</Fragment>
          ))}
        </TableBody>
      </Table>
    );
  };

  /** One area of «Все области»: its title and counters, and its rows only once the reader opens it or a search finds one. */
  const areaBlock = (one: Area): ReactElement | null => {
    const kinds = kindsInArea(one.id);
    if (kinds.length === 0) return null;
    const open = needle !== '' || openedAreas.has(one.id);
    return (
      <Disclosure
        key={one.id}
        open={open}
        onToggle={(event) => {
          const held = event.currentTarget.open;
          setOpenedAreas((before) => {
            const next = new Set(before);
            if (held) next.add(one.id); else next.delete(one.id);
            return next;
          });
        }}
        id={sectionId(one.id)}
        anchor
        space={{ bottom: 2 }}
        data-testid="catalogue-area-group"
        data-group={one.id}
      >
        <DisclosureSummary row full align="baseline" gapX={3} gapY={1}>
          <SectionTitle narrow>{one.id === OTHER_AREA ? t('knowledge.groupOther') : one.label}</SectionTitle>
          <Text small muted data-testid="catalogue-group-total">{countsOf(kinds)}</Text>
          {groupBox(kinds)}
        </DisclosureSummary>
        {open ? <Stack space={{ top: 1 }}>{kindTable(kinds)}</Stack> : null}
      </Disclosure>
    );
  };

  /** The chosen area: its own kinds, then each subgroup under its own small title, every row standing in full. */
  const areaPage = (one: Area): ReactElement => {
    const direct = one.direct.filter(matches);
    const subgroups = one.subgroups.map((subgroup) => ({ subgroup, kinds: subgroup.kinds.filter(matches) })).filter((held) => held.kinds.length > 0);
    return (
      <Stack gap={2} data-testid="catalogue-area-page" data-group={one.id}>
        <Stack row wrap full align="baseline" justify="between" gap={3}>
          <SectionTitle narrow>{one.id === OTHER_AREA ? t('knowledge.groupOther') : one.label}</SectionTitle>
          <Text small muted data-testid="catalogue-group-total">{countsOf(kindsInArea(one.id))}</Text>
          {groupBox(kindsInArea(one.id))}
        </Stack>
        {direct.length === 0 ? null : kindTable(direct)}
        {subgroups.map(({ subgroup, kinds }) => (
          <Stack key={subgroup.id} gap={1} id={sectionId(subgroup.id)} anchor data-testid="catalogue-subgroup" data-subgroup={subgroup.id}>
            <Stack row wrap full align="baseline" justify="between" gap={3}>
              <SmallTitle emphasis data-testid="catalogue-subgroup-title">{subgroup.label}</SmallTitle>
              <Text small muted data-testid="catalogue-subgroup-count">{countsOf(kinds)}</Text>
              {groupBox(kinds)}
            </Stack>
            {kindTable(kinds)}
          </Stack>
        ))}
      </Stack>
    );
  };

  // The way into the choice stands on the title's line, not among the filters (ALX-3088): the header draws what the section
  // offers, and the button states the mode the reader is in.
  const action = selecting
    ? <Button variant="ghost" size="default" onClick={leaveSelection} data-testid="catalogue-exit">{t('catalogue.exitSelection')}</Button>
    : <Button variant="default" size="default" onClick={enterSelection} data-testid="catalogue-select">{t('catalogue.select')}</Button>;
  const actionTarget = usePageAction(true);
  const actionInPage = actionTarget === null;
  const totalLine = `${t('catalogue.shown', { shown: new Intl.NumberFormat(language).format(shownKinds.length), total: t('catalogue.shownOf', { count: indexKinds.length }) })} · ${t('knowledge.catalogueEntities', { count: shownRecords })}`;

  return (
    <>
      {actionTarget === null ? null : createPortal(action, actionTarget)}
      <Stack gap={4} data-testid="catalogue-page">
        <MasterDetail
          lead={<Stack row wrap full align="baseline" justify="between" gap={3}>
            <Paragraph tone="secondary">{t('knowledge.catalogueIntro')}</Paragraph>
            {actionInPage ? action : null}
          </Stack>}
          panel={<>
            <Input
              type="search"
              data-field="search"
              value={search}
              onInput={(event) => { filter({ q: event.currentTarget.value }); }}
              placeholder={t('catalogue.search')}
              aria-label={t('catalogue.search')}
              data-testid="catalogue-search"
            />
            <ChoiceMenu
              label={t('catalogue.inProduct')}
              labelled
              value={taken}
              onChange={(next) => { filter({ taken: next }); }}
              testId="catalogue-taken-filter"
              options={[{ value: 'any', label: t('catalogue.any') }, { value: 'in', label: t('catalogue.inProductOnly') }, { value: 'out', label: t('catalogue.notInProduct') }]}
            />
            <ChoiceMenu
              label={t('catalogue.filledByFilter')}
              labelled
              value={fill}
              onChange={(next) => { filter({ fill: next }); }}
              testId="catalogue-fill-filter"
              options={[{ value: 'any', label: t('catalogue.any') }, { value: 'plugins', label: t('catalogue.fillPlugins') }, { value: 'agent', label: t('catalogue.fillAgent') }]}
            />
            {/* Below 1180 px the list of areas is this choice; at 1180 px and wider the list itself stands at the left. */}
            <ChoiceMenu
              label={t('catalogue.area')}
              labelled
              value={chosen === undefined ? '' : chosen.id}
              onChange={(next) => { filter({ area: next }); }}
              testId="catalogue-area"
              options={[{ value: '', label: t('catalogue.areaAll') }, ...groups.map((one) => ({ value: one.id, label: one.label }))]}
            />
            <Toggle pressed={onlyRecords} onPressedChange={(next) => { filter({ records: next }); }} data-testid="catalogue-records-toggle">{t('catalogue.recordsOnly')}</Toggle>
            <Text small muted data-testid="catalogue-total">{totalLine}</Text>
            <Button variant="ghost" size="default" onClick={resetFilters} data-testid="catalogue-reset">{t('catalogue.reset')}</Button>
            {fill !== 'any' && !planKnown ? <Paragraph small tone="muted" data-testid="catalogue-fill-unavailable">{t('catalogue.fillUnavailable')}</Paragraph> : null}
            {selecting ? (
              <>
                <Button size="default" variant={onlySelected ? 'default' : 'ghost'} onClick={() => { setOnlySelected((held) => !held); }} data-testid="catalogue-show-selected">{t(onlySelected ? 'catalogue.showAll' : 'catalogue.showSelected')}</Button>
                {selectionActions}
              </>
            ) : null}
          </>}
          groups={groups}
          selected={chosen === undefined ? '' : chosen.id}
          onSelect={(id) => { filter({ area: id }); }}
          allLabel={t('catalogue.areaAll')}
          label={t('catalogue.areas')}
        >
          {allRead.error === null ? null : <Alert variant="problem" data-testid="catalogue-error" space={{ bottom: 4 }}><AlertDescription>{allRead.error}</AlertDescription></Alert>}
          {index === null ? <Skeleton shape="title" /> : shownKinds.length === 0 ? (
            <Paragraph small tone="muted" data-testid="catalogue-nomatch">{t('catalogue.noMatch')}</Paragraph>
          ) : chosen === undefined ? (
            <Stack gap={1}>{structure.areas.map(areaBlock)}</Stack>
          ) : (
            areaPage(chosen)
          )}
        </MasterDetail>
        {selecting ? (
          <Stack stickyBottom space={{ top: 2 }} data-testid="catalogue-bottom">
            <Text small data-testid="catalogue-selected-count">{t('catalogue.selectedCount', { count: selection.length })}{' · '}{t('catalogue.dependencyCount', { count: added.size })}</Text>
            <InlineGroup flush>
              {selectionActions}
              <Button variant="default" size="default" disabled={selection.length === 0} disabledReason={t('catalogue.chooseKind')} onClick={() => context.open(prepareAddress(selection))} data-testid="catalogue-prepare">{t('catalogue.toPrepare')}</Button>
            </InlineGroup>
          </Stack>
        ) : null}
      </Stack>
    </>
  );
}
