
/**
 * The entity catalogue (the design change of madarch-64o5.71): every kind the product declares, read by default, with a
 * visible way into an explicit selection mode. A kind's definition, its entity count and whether the product holds it are
 * separate signs; the fill method comes from the server's plan. Selection is explicit: only a kind the product holds is
 * selectable, the prerequisites the server adds are marked «Нужно для X» and cannot be dropped while their dependant
 * stays, and the short bottom bar leads to the preparation panel.
 *
 * The catalogue's own index (ALX-3059) is the section's query: the product's published declarations, so every kind the
 * product declares stands here, including the kinds available to connect that the left menu leaves out. The plan completes
 * the rows and never blocks them: without it the ordinary filters keep working and the fill filter says its data is
 * unavailable.
 *
 * The page as a reader had it before PR #299 (madarch-64o5.133): its header states how many kinds and records stand in
 * view, each area and subgroup states its own share, every kind wears the state its fill left it in — never filled, filled
 * or failed — and a contents list follows the areas as the page scrolls. The state is the graph's count with the newest
 * run's own verdict on top of it.
 */
import { useEffect, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './ui/alert.js';
import { Badge } from './ui/badge.js';
import { Button } from './ui/button.js';
import { Checkbox } from './ui/checkbox.js';
import { Disclosure, DisclosureSummary } from './ui/disclosure.js';
import { Input } from './ui/input.js';
import { ChoiceMenu } from './ui/choice-menu.js';
import { Skeleton } from './ui/skeleton.js';
import { ResponsiveContents } from './ui/table-of-contents.js';
import { FieldLabel, InlineGroup, ListItem, Paragraph, PlainList, SectionTitle, SmallTitle, Stack, Text, TextLink } from './ui/typography.js';
import { readFillPlan, useCommandRead, useChangeStream, type FillPlanError, type FillPlanView, type FillRunSummary } from './command.js';
import { fetchFillRuns } from '../client.js';
import { fieldLabel, filledBy, planKindOf } from './plan-words.js';
import { PluginNames } from './plugin-names.js';
import { CATALOGUE_KIND } from '../../../../src/page-contract/index.js';
import { catalogueSelectionAddress, entityAddress, prepareAddress } from '../address.js';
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

interface Area {
  readonly id: string;
  readonly label: string;
  readonly direct: readonly IndexKind[];
  readonly subgroups: readonly { readonly id: string; readonly label: string; readonly kinds: readonly IndexKind[] }[];
}

/** The catalogue's top areas, their direct kinds and their sub-areas, in the manifest's group order. */
function areasOf(index: CatalogueIndex | null, kindOk: (kind: IndexKind) => boolean, language: string): Area[] {
  const groups = index?.groups ?? [];
  const known = new Set(groups.map((group) => group.name));
  const kinds = (index?.kinds ?? []).filter(kindOk);
  const top = groups.filter((group) => group.parent === null || !known.has(group.parent));
  const areas: Area[] = [];
  for (const group of top) {
    const subgroups = groups.filter((child) => child.parent === group.name).map((child) => ({
      id: child.name,
      label: child.labels[language] ?? child.labels.en ?? child.name,
      kinds: kinds.filter((kind) => kind.group === child.name),
    })).filter((subgroup) => subgroup.kinds.length > 0);
    const direct = kinds.filter((kind) => kind.group === group.name);
    if (direct.length > 0 || subgroups.length > 0) areas.push({ id: group.name, label: group.labels[language] ?? group.labels.en ?? group.name, direct, subgroups });
  }
  const loose = kinds.filter((kind) => kind.group === null || !known.has(kind.group));
  if (loose.length > 0) areas.push({ id: '', label: '', direct: loose, subgroups: [] });
  return areas;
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

/** One filter: the kit's one-choice-of-several menu, on the same line as the other controls. */
function FilterSelect({ label, value, options, onChange, testId }: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly onChange: (value: string) => void;
  readonly testId: string;
}): ReactElement {
  return (
    <FieldLabel stacked small>
      {label}
      <ChoiceMenu label={label} value={value} options={options} onChange={onChange} testId={testId} />
    </FieldLabel>
  );
}

export function CatalogueSection({ context }: { readonly context: SectionContext }): ReactElement {
  const { t, i18n } = useTranslation();
  const descriptionId = useId();
  const language = (context.language !== undefined && context.language !== '' ? context.language : (i18n.resolvedLanguage ?? 'en').startsWith('ru') ? 'ru' : 'en');
  const index = (context.data ?? null) as CatalogueIndex | null;
  const indexKinds = index?.kinds ?? [];
  const indexGroups = index?.groups ?? [];
  const base = context.base;
  const initialKinds = typeof context.variables['kinds'] === 'string' ? context.variables['kinds'] : '';
  // Only a kind the product holds is selectable, and only a connected kind reaches the plan: a kind available to connect
  // is listed and filtered like every other, but it is no goal of a fill (ALX-3059).
  const connected = new Set(indexKinds.filter((kind) => kind.inProduct).map((kind) => kind.key));
  const onlyConnected = (ids: Iterable<string>): Set<string> => new Set([...ids].filter((id) => connected.has(id)));
  const [selecting, setSelecting] = useState(context.variables['select'] === '1');
  const [selected, setSelected] = useState<Set<string>>(() => new Set(initialKinds.split(',').filter((kind) => kind !== '')));
  const lastKinds = useRef(initialKinds);
  const lastSelect = useRef(context.variables['select'] === '1');
  const [search, setSearch] = useState('');
  const [area, setArea] = useState('');
  const [taken, setTaken] = useState('any');
  const [fill, setFill] = useState('any');
  const [onlySelected, setOnlySelected] = useState(false);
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

  // A new address (the kind page's «Изменить состав», a reload) resets the mode and the explicit selection. A kind the
  // address names that the product does not hold is no goal of a fill: the plan and the address read `selection`, which
  // keeps the kinds the product holds (ALX-3059).
  useEffect(() => {
    const incoming = typeof context.variables['kinds'] === 'string' ? context.variables['kinds'] : '';
    const mode = context.variables['select'] === '1';
    if (incoming !== lastKinds.current || mode !== lastSelect.current) {
      lastKinds.current = incoming;
      lastSelect.current = mode;
      setSelecting(mode);
      setSelected(new Set(incoming.split(',').filter((kind) => kind !== '')));
    }
  }, [context.variables]);

  const added = new Map<string, string>();
  for (const entry of selectionPlan?.added ?? []) added.set(entry.kind, entry.neededBy);
  const active = new Set([...selection, ...added.keys()]);
  const errors = new Map((allPlan?.errors ?? []).map((error) => [error.kind, error]));
  const groupLabels = (id: string | null): string => id === null ? t('knowledge.groupOther') : indexGroups.find((group) => group.name === id)?.labels[language] ?? id;

  const sync = (next: Set<string>, mode = selecting): void => {
    const address = mode ? catalogueSelectionAddress([...next]) : '/p/catalogue';
    try { window.history.replaceState({}, '', `${base}${address}`); } catch { /* a browser that refuses history keeps the page */ }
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
  const matches = (kind: IndexKind): boolean => {
    if (needle !== '' && !lower(`${kind.one} ${kind.many} ${kind.definition ?? ''}`, language).includes(needle)) return false;
    if (area !== '' && kind.group !== area && !(indexGroups.find((group) => group.name === kind.group)?.parent === area)) return false;
    if (taken === 'in' && !kind.inProduct) return false;
    if (taken === 'out' && kind.inProduct) return false;
    if (fill !== 'any' && planKnown) {
      const filled = filledBy(planKindOf(allPlan, kind.key));
      if (fill === 'plugins' && filled.plugins.length === 0) return false;
      if (fill === 'agent' && filled.agent.length === 0) return false;
    }
    if (selecting && onlySelected && !active.has(kind.key)) return false;
    return true;
  };
  const areas = areasOf(index, matches, language);
  const kindsOf = (area: Area): IndexKind[] => [...area.direct, ...area.subgroups.flatMap((subgroup) => subgroup.kinds)];
  const shownKinds = areas.flatMap(kindsOf);
  const shownRecords = shownKinds.reduce((sum, kind) => sum + kind.count, 0);
  const selectionActions = (
    <>
      <Button variant="ghost" size="default" onClick={() => updateSelection(new Set())} data-testid="catalogue-clear-selection">{t('catalogue.clearSelection')}</Button>
      <Button variant="ghost" size="default" onClick={() => toggle(shownKinds.map((kind) => kind.key), true)} data-testid="catalogue-select-all">{t('catalogue.selectAll')}</Button>
    </>
  );
  /** The header's and each area's line: how many kinds stand here and how many records the graph holds of them. */
  const totalsOf = (kinds: readonly IndexKind[]): string =>
    `${t('knowledge.catalogueKinds', { count: kinds.length })}, ${t('knowledge.catalogueEntities', { count: kinds.reduce((sum, kind) => sum + kind.count, 0) })}`;
  const contents = areas.map((area) => ({
    id: sectionId(area.id === '' ? '\u0000other' : area.id),
    label: area.id === '' ? t('knowledge.groupOther') : area.label,
    children: area.subgroups.map((subgroup) => ({ id: sectionId(subgroup.id), label: subgroup.label })),
  }));
  const topAreas = [...new Set(indexGroups.filter((group) => group.parent === null || !new Set(indexGroups.map((one) => one.name)).has(group.parent)).map((group) => group.name))];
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

  const row = (kind: IndexKind): ReactElement => {
    const planKind = planKindOf(allPlan, kind.key);
    const filled = filledBy(planKind);
    const applicability = planKind?.applicability;
    // The server computes the dependencies; one it added without the product holding it keeps its reason here and never
    // becomes a goal of the fill.
    const needed = added.get(kind.key);
    const neededLabel = needed === undefined ? undefined : kindLabel(index, needed) ?? needed;
    const neededId = needed === undefined ? undefined : `${descriptionId}-${kind.key}`;
    const error: FillPlanError | undefined = errors.get(kind.key);
    const link = linkOf(kind);
    const state = stateOf(kind, failed);
    return (
      <ListItem key={kind.key} variant="divided" density="roomy" data-testid="catalogue-kind" data-kind={kind.key} data-changed={context.changedKinds?.has(kind.key) ? 'true' : undefined}>
        <Stack row align="start" gap={3}>
          {selecting && kind.inProduct ? (
            <Checkbox
              checked={active.has(kind.key)}
              disabled={needed !== undefined}
              aria-describedby={neededId}
              onCheckedChange={() => toggle([kind.key], !selection.includes(kind.key))}
              aria-label={kind.many}
              data-testid={`catalogue-kind-check-${kind.key}`}
            />
          ) : null}
          <Stack fill>
            <InlineGroup flush gapX={3}>
              {link === null ? <Text emphasis>{kind.many}</Text> : <TextLink href={link.href} onClick={link.onClick} emphasis>{kind.many}</TextLink>}
              <Text small muted data-testid="catalogue-count">{t('knowledge.catalogueEntities', { count: kind.count })}</Text>
              <Badge variant={state === 'never' ? 'outline' : 'solid'} data-testid="catalogue-state" data-state={state}>{t(`knowledge.catalogueState.${state}`)}</Badge>
              {kind.inProduct
                ? <Badge variant="outline" data-testid="catalogue-taken">{t('catalogue.taken')}</Badge>
                : <Badge variant="outline" data-testid="catalogue-available">{t('catalogue.available')}</Badge>}
            </InlineGroup>
            {kind.definition === null || kind.definition === '' ? null : <Paragraph small tone="secondary" data-testid="catalogue-definition">{kind.definition}</Paragraph>}
            {/* What a fill search recorded about the kind stands whether or not the product takes it: the record is the
                graph's fact, and a kind available to connect may carry one too. */}
            {applicability === undefined ? null : (
              <Stack grid gap={1} data-testid="catalogue-applicability">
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
        </Stack>
      </ListItem>
    );
  };

  return (
    <Stack layout="catalogue" gap={4} data-testid="catalogue-page">
      <Stack grid gap={4} shrinkable>
        <Stack row wrap align="end" justify="between" gap={3}>
          <Paragraph tone="secondary">{t('knowledge.catalogueIntro')}</Paragraph>
          {selecting ? (
            <Button variant="ghost" size="default" onClick={leaveSelection} data-testid="catalogue-exit">{t('catalogue.exitSelection')}</Button>
          ) : (
            <Button variant="default" size="default" onClick={enterSelection} data-testid="catalogue-select">{t('catalogue.select')}</Button>
          )}
        </Stack>
        {allRead.error === null ? null : <Alert variant="problem" data-testid="catalogue-error"><AlertDescription>{allRead.error}</AlertDescription></Alert>}
        {index === null ? <Skeleton shape="title" /> : (
          <>
            <Stack layout="filters">
              <FieldLabel stacked small>{t('catalogue.search')}
                <Input type="search" value={search} onInput={(event) => setSearch(event.currentTarget.value)} placeholder={t('catalogue.search')} aria-label={t('catalogue.search')} data-testid="catalogue-search" />
              </FieldLabel>
              <FilterSelect label={t('catalogue.area')} value={area} onChange={setArea} testId="catalogue-area" options={[{ value: '', label: t('catalogue.areaAll') }, ...topAreas.map((name) => ({ value: name, label: groupLabels(name) }))]} />
              <FilterSelect label={t('catalogue.inProduct')} value={taken} onChange={setTaken} testId="catalogue-taken-filter" options={[{ value: 'any', label: t('catalogue.any') }, { value: 'in', label: t('catalogue.inProductOnly') }, { value: 'out', label: t('catalogue.notInProduct') }]} />
              <FilterSelect label={t('catalogue.filledByFilter')} value={fill} onChange={setFill} testId="catalogue-fill-filter" options={[{ value: 'any', label: t('catalogue.any') }, { value: 'plugins', label: t('catalogue.fillPlugins') }, { value: 'agent', label: t('catalogue.fillAgent') }]} />
            </Stack>
            {fill !== 'any' && !planKnown ? <Paragraph small tone="muted" data-testid="catalogue-fill-unavailable">{t('catalogue.fillUnavailable')}</Paragraph> : null}
            <Stack row wrap align="center" gap={3}>
              <Text small muted data-testid="catalogue-total">{t('knowledge.catalogueKinds', { count: shownKinds.length })}{', '}{t('knowledge.catalogueEntities', { count: shownRecords })}</Text>
              {selecting ? (
                <>
                  <Button size="default" variant={onlySelected ? 'default' : 'ghost'} onClick={() => setOnlySelected((held) => !held)} data-testid="catalogue-show-selected">{t(onlySelected ? 'catalogue.showAll' : 'catalogue.showSelected')}</Button>
                  {selectionActions}
                </>
              ) : null}
            </Stack>
            {areas.length === 0 ? <Paragraph small tone="muted" data-testid="catalogue-nomatch">{t('catalogue.noMatch')}</Paragraph> : null}
            {areas.map((top) => (
              <Stack key={top.id === '' ? '\u0000other' : top.id} id={sectionId(top.id === '' ? '\u0000other' : top.id)} grid gap={3} anchor data-testid="catalogue-area" data-group={top.id}>
                <Stack row wrap full align="baseline" justify="between" gap={3}>
                  <SectionTitle narrow>{top.id === '' ? t('knowledge.groupOther') : top.label}</SectionTitle>
                  <Text small muted data-testid="catalogue-group-total">{totalsOf(kindsOf(top))}</Text>
                  {groupBox(kindsOf(top))}
                </Stack>
                {top.direct.length === 0 ? null : <PlainList flush>{top.direct.map(row)}</PlainList>}
                {top.subgroups.map((subgroup) => (
                  <Disclosure key={subgroup.id} open id={sectionId(subgroup.id)} card anchor data-testid="catalogue-subgroup" data-subgroup={subgroup.id}>
                    <DisclosureSummary row full align="baseline" gapX={3} gapY={1}>
                      <SmallTitle small emphasis>{subgroup.label}</SmallTitle>
                      <Text small muted data-testid="catalogue-subgroup-count">{totalsOf(subgroup.kinds)}</Text>
                      {groupBox(subgroup.kinds)}
                    </DisclosureSummary>
                    <PlainList flush>{subgroup.kinds.map(row)}</PlainList>
                  </Disclosure>
                ))}
              </Stack>
            ))}
          </>
        )}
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
      {areas.length === 0 ? null : <ResponsiveContents title={t('knowledge.catalogueViews.contents')} items={contents} />}
    </Stack>
  );
}
