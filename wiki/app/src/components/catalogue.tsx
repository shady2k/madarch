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
import { Fragment, useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Checkbox } from './ui/checkbox.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { Input } from './ui/input.js';
import { MasterDetail, rovingFocus, type MasterDetailGroup } from './ui/master-detail.js';
import { usePageAction } from './ui/page-actions.js';
import { Skeleton } from './ui/skeleton.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from './ui/table.js';
import { Toggle } from './ui/toggle.js';
import { FieldLabel, InlineGroup, Paragraph, SectionTitle, SmallTitle, Stack, Text, TextLink } from './ui/typography.js';
import { readFillPlan, useCommandRead, useChangeStream, type FillPlanError, type FillPlanView, type FillRunSummary } from './command.js';
import { fetchFillRuns } from '../client.js';
import { fieldLabel, filledBy, planKindOf } from './plan-words.js';
import { PluginNames } from './plugin-names.js';
import { CATALOGUE_KIND } from '../../../../src/page-contract/index.js';
import { catalogueAddress, catalogueFiltersOf, entityAddress, prepareAddress } from '../address.js';
import type { SectionContext } from './types.js';

const lower = (text: string, language: string): string => text.toLocaleLowerCase(language);

/** One kind as the catalogue index answers it: every declared kind, whether the product takes it or not. */
interface IndexKind {
  readonly key: string;
  readonly one: string;
  readonly many: string;
  readonly definition: string | null;
  readonly group: string | null;
  readonly count: number;
  /** The product takes the kind and its policy is not `none`: it is in the product even at zero records. */
  readonly inProduct: boolean;
  readonly templatePolicy: string;
  /** The kind's catalogue entry, when its page is reachable; a kind available to connect has none. */
  readonly entryId: string | null;
}

interface IndexGroup {
  readonly name: string;
  readonly labels: Readonly<Record<string, string | undefined>>;
  readonly parent: string | null;
}

/** The catalogue's own answer: the declared kinds and the product's groups, read in the page's request (ALX-3059). */
export interface CatalogueIndex {
  readonly kinds: readonly IndexKind[];
  readonly groups: readonly IndexGroup[];
}

interface Subgroup {
  readonly id: string;
  readonly label: string;
  readonly kinds: readonly IndexKind[];
}

interface Area {
  readonly id: string;
  readonly label: string;
  readonly direct: readonly IndexKind[];
  readonly subgroups: readonly Subgroup[];
}

/** The catalogue's top areas, their direct kinds and their sub-areas, in the manifest's group order. */
function areasOf(index: CatalogueIndex | null, language: string): Area[] {
  const groups = index?.groups ?? [];
  const known = new Set(groups.map((group) => group.name));
  const kinds = index?.kinds ?? [];
  const top = groups.filter((group) => group.parent === null || !known.has(group.parent));
  const areas: Area[] = [];
  for (const group of top) {
    const subgroups = groups.filter((child) => child.parent === group.name).map((child) => ({
      id: child.name,
      label: child.labels[language] ?? child.labels.en ?? child.name,
      kinds: kinds.filter((kind) => kind.group === child.name),
    }));
    areas.push({
      id: group.name,
      label: group.labels[language] ?? group.labels.en ?? group.name,
      direct: kinds.filter((kind) => kind.group === group.name),
      subgroups,
    });
  }
  const loose = kinds.filter((kind) => kind.group === null || !known.has(kind.group));
  if (loose.length > 0) areas.push({ id: OTHER_AREA, label: '', direct: loose, subgroups: [] });
  return areas;
}

/** The top area a kind's group belongs to: a subgroup stands in its area, and a kind of no declared group in «Прочее». */
function topAreaOf(groups: readonly IndexGroup[], group: string | null): string {
  if (group === null) return OTHER_AREA;
  const parents = new Map(groups.filter((one) => one.parent !== null).map((one) => [one.name, one.parent!]));
  let held = group;
  const seen = new Set<string>();
  while (parents.has(held) && !seen.has(held)) {
    seen.add(held);
    held = parents.get(held)!;
  }
  return held;
}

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

const sectionId = (key: string): string => `catalogue-section-${encodeURIComponent(key)}`;

/** The area that holds the kinds no declared group names: an address value of its own, never «all areas». */
const OTHER_AREA = '-';

const searchOf = (): string => (typeof window === 'undefined' ? '' : window.location.search);

export function CatalogueSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t, i18n } = useTranslation();
  const descriptionId = useId();
  const language = (context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en');
  const index = (context.data ?? null) as CatalogueIndex | null;
  const indexKinds = index?.kinds ?? [];
  const indexGroups = index?.groups ?? [];
  const base = context.base;
  const initialKinds = typeof context.variables['kinds'] === 'string' ? context.variables['kinds'] : '';
  // The filter slice is the address's (ALX-3088): a reload and a Back open the page with the filters it was left at.
  const opened = catalogueFiltersOf(searchOf());
  // Only a kind the product holds is selectable, and only a connected kind reaches the plan: a kind available to connect
  // is listed and filtered like every other, but it is no goal of a fill (ALX-3059).
  const connected = new Set(indexKinds.filter((kind) => kind.inProduct).map((kind) => kind.key));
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
  const allKinds = [...connected].sort();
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
  useChangeStream(context.base, () => { runs.reload(); });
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

  const added = new Map<string, string>();
  for (const entry of selectionPlan?.added ?? []) added.set(entry.kind, entry.neededBy);
  const active = new Set([...selection, ...added.keys()]);
  const errors = new Map((allPlan?.errors ?? []).map((error) => [error.kind, error]));
  /** The slice the address carries: every filter and the selection land in one address, so a press never drops the other. */
  const slice = { q: search, area, taken, fill, records: onlyRecords };
  const sync = (next: ReadonlySet<string>, mode = selecting, held = slice): void => {
    const address = catalogueAddress({ select: mode, kinds: mode ? [...next] : [], ...held });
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
  // stand collapsed, and their numbers still state what a search or a filter would find in them (ALX-3088).
  const matched = indexKinds.filter(matches);
  const structure = areasOf(index, language);
  const kindsInArea = (id: string): IndexKind[] => matched.filter((kind) => topAreaOf(indexGroups, kind.group) === id);
  const countsOf = (kinds: readonly IndexKind[]): string =>
    `${t('knowledge.catalogueKinds', { count: kinds.length })}, ${t('knowledge.catalogueEntities', { count: kinds.reduce((sum, kind) => sum + kind.count, 0) })}`;
  const chosen = structure.find((one) => one.id === area);
  const groups: MasterDetailGroup[] = structure.map((one) => ({ id: one.id, label: one.id === OTHER_AREA ? t('knowledge.groupOther') : one.label, count: kindsInArea(one.id).length }));
  const shownKinds = chosen === undefined ? matched : kindsInArea(chosen.id);
  const shownRecords = shownKinds.reduce((sum, kind) => sum + kind.count, 0);
  const selectionActions = (
    <>
      <Button variant="ghost" size="default" onClick={() => updateSelection(new Set())} data-testid="catalogue-clear-selection">{t('catalogue.clearSelection')}</Button>
      <Button variant="ghost" size="default" onClick={() => toggle(shownKinds.map((kind) => kind.key), true)} data-testid="catalogue-select-all">{t('catalogue.selectAll')}</Button>
    </>
  );
  const linkOf = (kind: IndexKind): { href: string; onClick: (event: ReactMouseEvent<HTMLAnchorElement>) => void } | null => {
    if (kind.entryId === null) return null;
    const href = entityAddress(CATALOGUE_KIND, kind.entryId);
    return { href: base + href, onClick: (event) => { event.preventDefault(); context.open(href); } };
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

  /** One kind's fill: what the plan states of it, the reason the server added it, and the run's verdict on its fields. */
  const detailsOf = (kind: IndexKind): ReactElement => {
    const planKind = planKindOf(allPlan, kind.key);
    const filled = filledBy(planKind);
    const applicability = planKind?.applicability;
    // The server computes the dependencies; one it added without the product holding it keeps its reason here and never
    // becomes a goal of the fill.
    const needed = added.get(kind.key);
    const neededLabel = needed === undefined ? undefined : kindLabel(index, needed) ?? needed;
    const neededId = needed === undefined ? undefined : `${descriptionId}-${kind.key}`;
    const error: FillPlanError | undefined = errors.get(kind.key);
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
              {neededLabel === undefined ? null : <Paragraph small tone="muted" id={neededId} data-testid="catalogue-needed">{t('catalogue.neededFor', { kind: neededLabel })}</Paragraph>}
            </Stack>
          </Disclosure>
        </TableCell>
      </TableRow>
    );
  };

  /** One kind as a dense row: its name, one line of description, its records and the state a fill left it in. */
  const row = (kind: IndexKind): ReactElement => {
    const link = linkOf(kind);
    const state = stateOf(kind, failed);
    return (
      <TableRow
        key={kind.key}
        data-testid="catalogue-kind"
        data-kind={kind.key}
        data-master-row
        tabIndex={-1}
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
          {link === null ? <Text emphasis>{kind.many}</Text> : <TextLink href={link.href} onClick={link.onClick} emphasis>{kind.many}</TextLink>}
        </TableCell>
        <TableCell data-column="description">
          <Text small muted data-testid="catalogue-definition">{kind.definition}</Text>
        </TableCell>
        <TableCell numeric data-testid="catalogue-count">{new Intl.NumberFormat(language).format(kind.count)}</TableCell>
        <TableCell data-column="state">
          <InlineGroup flush gapX={2} gapY={1}>
            <Badge variant={state === 'never' ? 'outline' : 'solid'} data-testid="catalogue-state" data-state={state}>{t(`knowledge.catalogueState.${state}`)}</Badge>
            {kind.inProduct
              ? <Badge variant="outline" data-testid="catalogue-taken">{t('catalogue.taken')}</Badge>
              : <Badge variant="outline" data-testid="catalogue-available">{t('catalogue.available')}</Badge>}
          </InlineGroup>
        </TableCell>
      </TableRow>
    );
  };

  /** The kinds of one block: a header that names its columns, then the rows and the fill each stands behind a press. */
  const kindTable = (kinds: readonly IndexKind[]): ReactElement => (
    <Table density="compact" data-testid="catalogue-kinds" onKeyDown={(event) => { rovingFocus(event, '[data-master-row]'); }}>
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
        {kinds.map((kind) => <Fragment key={kind.key}>{row(kind)}{detailsOf(kind)}</Fragment>)}
      </TableBody>
    </Table>
  );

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
  const areaPage = (one: Area): ReactElement => (
    <Stack gap={2} data-testid="catalogue-area-page" data-group={one.id}>
      <Stack row wrap full align="baseline" justify="between" gap={3}>
        <SectionTitle narrow>{one.id === OTHER_AREA ? t('knowledge.groupOther') : one.label}</SectionTitle>
        <Text small muted data-testid="catalogue-group-total">{countsOf(kindsInArea(one.id))}</Text>
        {groupBox(kindsInArea(one.id))}
      </Stack>
      {one.direct.filter(matches).length === 0 ? null : kindTable(one.direct.filter(matches))}
      {one.subgroups.map((subgroup) => {
        const kinds = subgroup.kinds.filter(matches);
        if (kinds.length === 0) return null;
        return (
          <Stack key={subgroup.id} gap={1} id={sectionId(subgroup.id)} anchor data-testid="catalogue-subgroup" data-subgroup={subgroup.id}>
            <Stack row wrap full align="baseline" justify="between" gap={3}>
              <SmallTitle emphasis data-testid="catalogue-subgroup-title">{subgroup.label}</SmallTitle>
              <Text small muted data-testid="catalogue-subgroup-count">{countsOf(kinds)}</Text>
              {groupBox(kinds)}
            </Stack>
            {kindTable(kinds)}
          </Stack>
        );
      })}
    </Stack>
  );

  // The way into the choice stands on the title's line, not among the filters (ALX-3088): the header draws what the section
  // offers, and the button states the mode the reader is in.
  const action = selecting
    ? <Button variant="ghost" size="default" onClick={leaveSelection} data-testid="catalogue-exit">{t('catalogue.exitSelection')}</Button>
    : <Button variant="default" size="default" onClick={enterSelection} data-testid="catalogue-select">{t('catalogue.select')}</Button>;
  const actionTarget = usePageAction(true);
  const actionInPage = actionTarget === null;
  const totalLine = `${t('catalogue.shown', { shown: t('knowledge.catalogueKinds', { count: shownKinds.length }), total: t('knowledge.catalogueKinds', { count: indexKinds.length }) })} · ${t('knowledge.catalogueEntities', { count: shownRecords })}`;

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
          {index === null ? <Skeleton shape="title" /> : matched.length === 0 ? (
            <Paragraph small tone="muted" data-testid="catalogue-nomatch">{t('catalogue.noMatch')}</Paragraph>
          ) : chosen === undefined ? (
            <Stack gap={1}>{structure.map(areaBlock)}</Stack>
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
