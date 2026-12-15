/**
 * One page drawn from its composition (decision 0036, sections 6 and 7): every section in the order the template put it,
 * each by the component it names, and a `tabs` section holding the sections it groups.
 */
import { Fragment, type ReactElement } from 'react';
import { createPortal } from 'react-dom';
import { CATALOGUE_KIND, sectionOpenFor, titleIn, type ComposedSection, type PageComposition } from '../../../src/page-contract/index.js';
import { useTranslation } from 'react-i18next';
import { Disclosure, DisclosureSummary } from './components/ui/disclosure.js';
import { Alert, AlertDescription, AlertTitle } from './components/ui/alert.js';
import { SegmentedChoice } from './components/ui/segmented-choice.js';
import { BulletList, InlineGroup, ListItem, PageArticle, PageSection, SectionTitle, TextLink } from './components/ui/typography.js';
import { HeaderSection } from './components/header.js';
import { PageActionsProvider, usePageAction } from './components/ui/page-actions.js';
import { at } from './components/format.js';
import { edgesOf, nextOf, totalOf } from './components/connection.js';
import { FactsSection } from './components/facts.js';
import { FactSection } from './components/fact.js';
import { DetailsSection } from './components/details.js';
import { TextSection } from './components/text.js';
import { follow, RelationsSection } from './components/relations.js';
import { StatsStripSection } from './components/stats-strip.js';
import { TableSection } from './components/table.js';
import { BarsSection } from './components/bars.js';
import { TreemapSection } from './components/treemap.js';
import { DiagramSection, diagramDrawsNothing } from './components/diagram.js';
import { SourceSection, SourcePageSection } from './components/source.js';
import { FileTextSection } from './components/file-text.js';
import { TabsSection } from './components/tabs.js';
import { SearchSection } from './components/search.js';
import { RunSection } from './components/run.js';
import { KindsSection } from './components/kinds.js';
import { CatalogueSection } from './components/catalogue.js';
import { DependenciesSection } from './components/dependencies.js';
import { PrepareSection } from './components/prepare.js';
import { RunsSection } from './components/runs.js';
import { LogsSection } from './components/logs.js';
import { FillKindSection } from './components/fill-kind.js';
import { AuthoredSection } from './components/authored.js';
import { FirstRunSection } from './components/first-run.js';
import { ProblemsSection } from './components/problems.js';
import { SourcesSection } from './components/sources.js';
import { ProductOverviewSection } from './components/overview.js';
import { RepositoriesSection } from './components/repositories.js';
import { SettingsSection } from './components/settings.js';
import { AgentJournalSection } from './components/agent-journal.js';
import type { MachineSettings, SectionContext } from './components/types.js';
import type { Navigation } from './client.js';
import { entityAddress, entityJournalAddress, kindRecordsAddress, type OpenPage } from './address.js';

export interface PageRuntime {
  readonly base: string;
  readonly language: string;
  readonly busy: boolean;
  /** The page's variables as the composition bound them (a `run` component reads its run from one). */
  readonly variables: Readonly<Record<string, unknown>>;
  readonly open: OpenPage;
  readonly reload: (variables: Record<string, unknown>) => void;
  /**
   * Writes an address of the page's own state — a filter, a mode — without asking the page again (ALX-3122): the address
   * bar and the tab in front follow it, and the answer the page holds stands.
   */
  readonly quiet?: (address: string) => void;
  /** The frame's own reading: the product's name and the kinds the sidebar lists. */
  readonly product: string | null;
  readonly navigation: Navigation | null;
  /** Applies a role the reader chose on this page and keeps it for the frame. */
  readonly onRole?: (role: string) => void;
  /**
   * This machine's plugin isolation, as the frame read it once (`/api/settings`): the pages that offer the choice read
   * it here, so no page asks the machine's settings for itself.
   */
  readonly machine?: MachineSettings;
  /** The frame page or template page the address names, when it names one; an entity's page trails its kind. */
  readonly subject?: string;
  readonly diagramRevision?: string;
  readonly pageName: string | null;
  /** The reader's role: a section its template does not open for that role stands collapsed under its title. */
  readonly role: string;
  /** Kinds a unit publication just changed: a page that shows them may highlight them. */
  readonly changedKinds?: ReadonlySet<string>;
  /**
   * The catalogue's selection mode, as the address in front holds it (ALX-3148, items 2 and 3): the mode is the page's own
   * state, so the frame states it here on every address move and a section that the mode silences follows it.
   */
  readonly choosing?: boolean;
  /** The template findings the page's template answered: listed above the page's sections, not drawn instead of them. */
  readonly findings?: PageComposition['findings'];
}

/** The whole page: its sections in order, the ones a tab groups left to the tab. */
export function PageView({ composition, data, runtime }: { readonly composition: PageComposition; readonly data: Record<string, unknown>; readonly runtime: PageRuntime }): ReactElement {
  const { t } = useTranslation();
  const tabbed = new Set<string>();
  for (const section of composition.sections) {
    if (section.component !== 'tabs') continue;
    const groups = Array.isArray(section.params['groups']) ? (section.params['groups'] as { sections?: unknown }[]) : [];
    const ids = [...(Array.isArray(section.params['sections']) ? section.params['sections'] : []), ...groups.flatMap((group) => (Array.isArray(group.sections) ? group.sections : []))];
    for (const id of ids) if (typeof id === 'string') tabbed.add(id);
  }
  // A section the data leaves empty is not drawn at all: an entity with no relations shows no empty relation box, and
  // no heading over nothing (madarch-64o5.83).
  const drawsNothing = (section: ComposedSection): boolean => {
    // A picture its template stands only while the links exist takes its title with it: a column with no foreign key, no
    // reference and no index shows neither a frame nor a heading over one (ALX-3114).
    if (section.component === 'diagram') return diagramDrawsNothing(section.params, data[section.id]);
    // The catalogue's dependency graph speaks of the whole catalogue: in selection mode it stands under the panel that presses
    // «К настройке запуска», so the section says nothing at all, its title with it (ALX-3148, item 3).
    if (section.component === 'dependencies') return runtime.choosing === true;
    if (section.component !== 'relations') return false;
    // A page that read nothing but was cut still holds rows: hiding it would hide the cut with it (ALX-3037).
    const cut = (value: unknown): boolean => totalOf(value) > edgesOf(value).length || nextOf(value).hasNext;
    if (Array.isArray(section.params['sources'])) {
      return section.params['sources'].every((source: { path?: unknown; after?: unknown }) => {
        if (typeof source.after === 'string' && runtime.variables[source.after] != null) return false;
        const held = at(data[section.id], source.path);
        return edgesOf(held).length === 0 && !cut(held);
      });
    }
    const held = at(data[section.id], section.params['path']);
    return edgesOf(held).length === 0 && !cut(held);
  };
  const catalogueView = composition.catalogueView
    ?? (composition.kindRecords === undefined ? undefined : { id: composition.kindRecords.id, view: 'records' as const });
  const render = (section: ComposedSection): ReactElement | null => {
    if (drawsNothing(section)) return null;
    // A header draws the page's own title, so it carries no section title above it.
    const title = section.component === 'header' || (section.component === 'diagram' && section.params['showDiagram'] === false)
      ? undefined : titleIn(section.title, runtime.language);
    const named = title !== undefined && title !== '';
    // The role's own page (decision 0036, section 6): a section the template does not open for the reader's role stays on
    // the page, collapsed under its title. A section the template never titled stays open: it has no word to collapse under.
    // A section the template itself puts behind a press (madarch-47vw.20) stands collapsed for every reader and every role.
    const collapsed = named && (section.collapsed === true || !sectionOpenFor(section, runtime.role));
    const context: SectionContext = {
      section,
      subject: runtime.subject,
      diagramRevision: runtime.diagramRevision,
      role: runtime.role,
      routeParams: composition.routeParams,
      data: data[section.id],
      language: runtime.language,
      base: runtime.base,
      busy: runtime.busy,
      variables: runtime.variables,
      open: runtime.open,
      reload: runtime.reload,
      ...(runtime.quiet === undefined ? {} : { quiet: runtime.quiet }),
      renderSection: (id) => {
        const held = composition.sections.find((one) => one.id === id);
        return held === undefined ? null : render(held);
      },
      product: runtime.product,
      navigation: runtime.navigation,
      ...(runtime.onRole === undefined ? {} : { onRole: runtime.onRole }),
      ...(runtime.machine === undefined ? {} : { machine: runtime.machine }),
      pageName: runtime.pageName,
      ...(runtime.changedKinds === undefined ? {} : { changedKinds: runtime.changedKinds }),
      // The press of a collapsed section already states its title, so the component inside does not state it again
      // (madarch-47vw.39).
      ...(collapsed ? { titleStated: true } : {}),
    };
    // Header-slot action sections portal their controls into PageActionsMount and need no flow wrapper.
    if (section.component === 'fill-kind' || (section.component === 'authored' && section.params['mode'] === 'create')) {
      return <Fragment key={section.id}>{componentOf(section, context, composition.sections, composition.journal)}</Fragment>;
    }
    return (
      <PageSection key={section.id} data-section={section.id}>
        {collapsed
          ? (
            <Disclosure data-testid="collapsed-section" data-section-id={section.id}>
              <DisclosureSummary><SectionTitle>{title}</SectionTitle></DisclosureSummary>
              {componentOf(section, context, composition.sections, composition.journal)}
            </Disclosure>
          )
          : (
            <>
              {named && section.component !== 'diagram' ? <SectionTitle>{title}</SectionTitle> : null}
              {componentOf(section, context, composition.sections, composition.journal)}
            </>
          )}
      </PageSection>
    );
  };
  const findings = runtime.findings ?? [];
  const journal = composition.journal;
  const switchView = journal === undefined ? null : runtime.base + (journal.open
    ? entityAddress(journal.kind, journal.id) : entityJournalAddress(journal.kind, journal.id));
  // A page's template says where its way into the journal stands: the top unless it puts it below the page's sections, and
  // a page that asks for none keeps the journal's own address reachable elsewhere (madarch-47vw.23).
  const journalPlace = composition.journalLink ?? 'top';
  const journalLink = switchView === null || journalPlace === 'none' ? null : (
    <InlineGroup data-journal="navigation">
      <TextLink href={switchView} {...follow(runtime.open, switchView)}>{t(journal?.open ? 'journal.entity' : 'journal.title')}</TextLink>
    </InlineGroup>
  );
  return (
    <PageActionsProvider>
    {catalogueView === undefined ? null : <KindViewSwitch id={catalogueView.id} view={catalogueView.view} open={runtime.open} />}
    <PageArticle data-testid="page">
      {journalPlace === 'top' ? journalLink : null}
      {findings.length === 0 ? null : (
        <Alert variant="problem" data-testid="template-findings">
          <AlertTitle>{t('knowledge.templateFindings')}</AlertTitle>
          <AlertDescription>
            <BulletList>
              {findings.map((finding) => <ListItem key={`${finding.file}:${String(finding.line)}:${finding.path}`}>{`${finding.file}:${String(finding.line)}: ${finding.message}`}</ListItem>)}
            </BulletList>
          </AlertDescription>
        </Alert>
      )}
      {composition.sections.filter((section) => !tabbed.has(section.id)).map(render)}
      {journalPlace === 'bottom' ? journalLink : null}
    </PageArticle>
    </PageActionsProvider>
  );
}

function KindViewSwitch({ id, view, open }: { readonly id: string; readonly view: 'records' | 'about'; readonly open: OpenPage }): ReactElement | null {
  const { t } = useTranslation();
  const target = usePageAction(true, 'kind-view', 10);
  if (target === null) return null;
  return createPortal(
    <SegmentedChoice
      label={t('knowledge.kindViewMode')}
      testId="kind-view-switch"
      value={view}
      options={[
        { value: 'records', label: t('knowledge.viewRecords'), testId: 'kind-view-records' },
        { value: 'about', label: t('knowledge.aboutKind'), testId: 'kind-view-about' },
      ]}
      onChange={(next) => {
        if (next === view) return;
        open(next === 'records' ? kindRecordsAddress(id) : entityAddress(CATALOGUE_KIND, id));
      }}
    />,
    target,
  );
}

function componentOf(section: ComposedSection, context: SectionContext, sections: readonly ComposedSection[], journal: PageComposition['journal']): ReactElement {
  switch (section.component) {
    case 'header': return <HeaderSection context={context} />;
    case 'stats-strip': return <StatsStripSection context={context} />;
    case 'facts': return <FactsSection context={context} />;
    case 'fact': return <FactSection context={context} />;
    case 'details': return <DetailsSection context={context} />;
    case 'text': return <TextSection context={context} />;
    case 'relations': return <RelationsSection context={context} />;
    case 'table': return <TableSection context={context} />;
    case 'bars': return <BarsSection context={context} />;
    case 'treemap': return <TreemapSection context={context} />;
    case 'diagram': return <DiagramSection context={context} />;
    case 'source': return <SourceSection context={context} />;
    case 'source-page': return <SourcePageSection context={context} />;
    case 'agent-journal': return <AgentJournalSection context={context} entity={journal} />;
    case 'file-text': return <FileTextSection context={context} />;
    case 'tabs': return <TabsSection key={context.subject ?? context.pageName} context={context} sections={sections} />;
    case 'search': return <SearchSection context={context} />;
    case 'kinds': return <KindsSection context={context} />;
    case 'catalogue': return <CatalogueSection context={context} />;
    case 'dependencies': return <DependenciesSection context={context} />;
    case 'prepare': return <PrepareSection context={context} />;
    case 'runs': return <RunsSection context={context} />;
    case 'first-run': return <FirstRunSection context={context} />;
    case 'fill-kind': return <FillKindSection context={context} />;
    case 'authored': return <AuthoredSection context={context} />;
    case 'run': return <RunSection context={context} />;
    case 'problem-actions': return <ProblemsSection context={context} />;
    case 'settings-form': return <SettingsSection context={context} />;
    case 'sources': return <SourcesSection context={context} />;
    case 'product-overview': return <ProductOverviewSection context={context} />;
    case 'repositories': return <RepositoriesSection context={context} />;
    case 'logs': return <LogsSection context={context} />;
  }
}
