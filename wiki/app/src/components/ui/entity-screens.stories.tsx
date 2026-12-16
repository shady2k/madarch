/**
 * Iteration 3 screen templates — the entity card: one floating sheet with the title
 * line, structured facts, the details grid, provenance chips, readable relations and
 * the authored actions, in both themes and with empty answers.
 */
import { useState, type ReactElement, type ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { AuthoredSection } from '../authored.js';
import { DetailsSection } from '../details.js';
import { FactSection } from '../fact.js';
import { FactsSection } from '../facts.js';
import { HeaderSection } from '../header.js';
import { PageTabs } from '../page-tabs.js';
import { RelationsSection } from '../relations.js';
import { ShellContent, ShellDocument } from './shell.js';
import { PageActionsProvider } from './page-actions.js';
import { PageArticle, PageTitle, Stack } from './typography.js';
import type { Navigation } from '../../client.js';
import type { SectionContext } from '../types.js';

const meta = { title: 'v4/Entity screens', parameters: { docs: { story: { inline: false } } } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

const navigation = {
  product: 'atlas',
  groups: [],
  purposes: [],
  kinds: [
    { kind: 'demo.file', one: 'File', many: 'Files', definition: 'A source file.', taken: true, authored: true, group: 'code', nav: null, purpose: null, audience: null, count: 42, entryId: 'entry-files' },
    { kind: 'demo.symbol', one: 'Symbol', many: 'Symbols', definition: 'A named declaration.', taken: true, authored: false, group: 'code', nav: null, purpose: null, audience: null, count: 18, entryId: 'entry-symbols' },
    { kind: 'note', one: 'Note', many: 'Notes', definition: 'A written note.', taken: true, authored: true, group: 'architecture', nav: null, purpose: null, audience: null, count: 2, entryId: 'entry-notes' },
  ],
} satisfies Navigation;

const origin = {
  source: { id: 'source-git', kind: 'demo.repository', label: 'git' },
  evidence: [{
    selected: true,
    value: 'src/domain/order.ts',
    target: { kind: 'demo.file', id: 'file-1', label: 'src/domain/order.ts' },
    locator: { repository: 'atlas', path: 'src/domain/order.ts', lineStart: 1, lineEnd: 80 },
  }],
};

const entity = {
  id: 'file-1',
  revision: 'example-revision',
  kind: 'demo.file',
  label: 'src/domain/order.ts',
  template: 'file',
  trail: [{ kind: 'demo.repository', id: 'repo-1', label: 'atlas' }],
  origin,
  facts: {
    lines: 80,
    language: 'TypeScript',
    modifiedAt: '2026-12-09T12:00:00.000Z',
    summary: 'Total calculation and the validation of placed orders.',
    warning: 'The source index covers the default branch.',
  },
  details: [
    {
      name: 'path', label: 'Path', type: 'text', key: true, value: 'src/domain/order.ts',
      assertions: [{ selected: true, value: 'src/domain/order.ts', source: { id: 'source-git', kind: 'demo.repository', label: 'git' }, evidence: origin.evidence }],
    },
    {
      name: 'language', label: 'Language', type: 'text', value: 'TypeScript',
      assertions: [{ selected: true, value: 'TypeScript', source: { id: 'source-git', kind: 'demo.repository', label: 'git' }, evidence: origin.evidence }],
    },
    {
      name: 'summary', label: 'Summary', type: 'text', value: 'Total calculation and the validation of placed orders.',
      assertions: [{ selected: true, value: 'Total calculation and the validation of placed orders.', source: { id: 'source-git', kind: 'demo.repository', label: 'git' }, evidence: origin.evidence }],
    },
  ],
  relations: {
    totalCount: 3,
    edges: [
      {
        node: {
          relation: 'contains', label: 'Contains', inverse: false,
          from: { kind: 'demo.symbol', id: 'sym-1', label: 'Order', trail: [{ kind: 'demo.file', id: 'file-1', label: 'order.ts' }] },
        },
      },
      {
        node: {
          relation: 'dependsOn', label: 'Depends on', inverse: false,
          from: { kind: 'demo.file', id: 'file-2', label: 'src/domain/money.ts' },
        },
      },
      {
        node: {
          relation: 'changedBy', label: 'Changed by', inverse: false,
          from: { kind: 'demo.commit', id: 'commit-abc', label: 'a1b2c3d', message: 'Add order validation', authoredAt: '2026-12-09T12:00:00.000Z', author: { label: 'Alex' } },
        },
      },
    ],
  },
};

function EntityPage({ children }: { readonly children: ReactNode }): ReactElement {
  return <ShellDocument><ShellContent><PageArticle>{children}</PageArticle></ShellContent></ShellDocument>;
}

function contextOf(section: SectionContext['section'], data: unknown, overrides: Partial<SectionContext> = {}): SectionContext {
  return {
    section, data, language: 'en', base: '', busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    quiet: () => undefined, renderSection: () => null, product: 'atlas', navigation, pageName: null, ...overrides,
  };
}

const headerSection = {
  id: 'header', component: 'header', on: 'entity',
  title: { en: 'Order file' },
  params: {
    titlePath: 'label', kindPath: 'kind', provenancePath: 'origin', chainPath: 'trail',
    'metadata-line': [
      { label: { en: 'Template', ru: 'Шаблон' }, path: 'template', values: { file: { en: 'File', ru: 'Файл' } } },
    ],
  },
} as unknown as SectionContext['section'];

const factsSection = {
  id: 'facts', component: 'facts', on: 'entity', title: { en: 'Facts' },
  params: {
    provenancePath: 'origin', omitEmpty: false,
    rows: [
      { label: { en: 'Lines', ru: 'Строк' }, path: 'facts.lines', format: 'number' },
      { label: { en: 'Language', ru: 'Язык' }, path: 'facts.language' },
      { label: { en: 'Modified', ru: 'Изменён' }, path: 'facts.modifiedAt', format: 'date' },
      { label: { en: 'Summary', ru: 'Кратко' }, path: 'facts.summary' },
      { label: { en: 'Coverage', ru: 'Покрытие' }, path: 'facts.warning', format: 'warning' },
    ],
  },
} as unknown as SectionContext['section'];

const detailsSection = {
  id: 'details', component: 'details', on: 'entity', title: { en: 'Details' },
  params: { path: 'details' },
} as unknown as SectionContext['section'];

const relationsChipsSection = {
  id: 'relations', component: 'relations', on: 'entity', title: { en: 'Relations' },
  params: { path: 'relations', layout: 'chips' },
} as unknown as SectionContext['section'];

const authoredSection = {
  id: 'authored', component: 'authored', on: 'entity', title: { en: 'Edit' },
  params: { mode: 'edit' },
} as unknown as SectionContext['section'];

function EntityScreen({ compactRelations = true }: { readonly compactRelations?: boolean }): ReactElement {
  const relations = compactRelations ? relationsChipsSection : { ...relationsChipsSection, params: { path: 'relations' } };
  return (
    <EntityPage>
      <PageActionsProvider>
        <Stack gap={5}>
          <HeaderSection context={contextOf(headerSection, entity)} />
          <FactsSection context={contextOf(factsSection, entity)} />
          <DetailsSection context={contextOf(detailsSection, entity)} />
          <RelationsSection context={contextOf(relations, entity)} />
          <AuthoredSection context={contextOf(authoredSection, entity)} />
        </Stack>
      </PageActionsProvider>
    </EntityPage>
  );
}

export const EntityCardLight: Story = {
  globals: { theme: 'light' },
  render: () => <EntityScreen />,
};

export const EntityCardDark: Story = {
  globals: { theme: 'dark' },
  render: () => <EntityScreen />,
};

export const EntityRelationsTable: Story = {
  globals: { theme: 'dark' },
  render: () => <EntityScreen compactRelations={false} />,
};

export const EntityEmptyDetails: Story = {
  render: () => {
    const empty = { ...entity, details: [], relations: { totalCount: 0, edges: [] } };
    return (
      <EntityPage>
        <Stack gap={5}>
          <HeaderSection context={contextOf(headerSection, empty)} />
          <DetailsSection context={contextOf(detailsSection, empty)} />
          <RelationsSection context={contextOf(relationsChipsSection, empty)} />
        </Stack>
      </EntityPage>
    );
  },
};

export const EntityFactCard: Story = {
  globals: { theme: 'dark' },
  render: () => (
    <EntityPage>
      <FactSection context={contextOf(
        {
          id: 'fact-count', component: 'fact', on: 'query', title: { en: 'Files' },
          params: { kind: 'demo.file', display: 'number' },
        } as unknown as SectionContext['section'],
        { count: 42 },
      )} />
    </EntityPage>
  ),
};

function TabsScreen(): ReactElement {
  const [active, setActive] = useState('t1');
  const [tabs, setTabs] = useState([
    { key: 't1', address: '/e/demo.file/file-1', title: 'order.ts' },
    { key: 't2', address: '/e/demo.file/file-2', title: 'money.ts' },
    { key: 't3', address: '/e/note/note-1', title: 'Order domain' },
  ]);
  return (
    <EntityPage>
      <Stack gap={4}>
        <PageTitle>Open pages</PageTitle>
        <PageTabs
          tabs={tabs}
          active={active}
          activate={setActive}
          close={(key) => {
            const remaining = tabs.filter((tab) => tab.key !== key);
            setTabs(remaining);
            if (key === active) setActive(remaining[0]?.key ?? '');
          }}
        />
        <HeaderSection context={contextOf(headerSection, entity)} />
        <FactsSection context={contextOf(factsSection, entity)} />
      </Stack>
    </EntityPage>
  );
}

export const EntityTabsLight: Story = {
  globals: { theme: 'light' },
  render: () => <TabsScreen />,
};
