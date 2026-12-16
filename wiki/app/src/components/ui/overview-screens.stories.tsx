/**
 * Iteration 3 screen templates — the overview and the catalogue in both themes and in
 * their empty, filled and failed states. The components read the same command
 * endpoints as the app, so each story pins a small in-memory answer while it is
 * mounted in its own preview frame.
 */
import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { ShellContent, ShellDocument } from './shell.js';
import { ChangeStreamEnabled } from '../command.js';
import { CatalogueSection } from '../catalogue.js';
import { KindsSection } from '../kinds.js';
import { ProductOverviewSection } from '../overview.js';
import { StatsStripSection } from '../stats-strip.js';
import { PageArticle, Stack } from './typography.js';
import type { Navigation } from '../../client.js';
import type { SectionContext } from '../types.js';

const meta = {
  title: 'v4/Screens',
  // Each mode has its own preview window and command-read cache when embedded in Docs.
  parameters: { docs: { story: { inline: false } } },
} satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

type Mode = 'filled' | 'empty' | 'failed' | 'running';

const navigation = {
  product: 'atlas',
  groups: [],
  purposes: [],
  kinds: [
    { kind: 'demo.file', one: 'File', many: 'Files', definition: 'A source file.', taken: true, authored: false, group: 'code', nav: null, purpose: null, audience: null, count: 42, entryId: 'entry-files' },
    { kind: 'demo.decision', one: 'Decision', many: 'Decisions', definition: 'An accepted choice.', taken: true, authored: false, group: 'architecture', nav: null, purpose: null, audience: null, count: 7, entryId: 'entry-decisions' },
    { kind: 'demo.runbook', one: 'Runbook', many: 'Runbooks', definition: 'How to operate.', taken: true, authored: false, group: 'operations', nav: null, purpose: null, audience: null, count: 2, entryId: 'entry-runbooks' },
  ],
} satisfies Navigation;

const runs = [
  {
    runId: 'fill-2026-12-10', state: 'succeeded', phase: 'succeeded', final: true,
    startedAt: '2026-12-10T09:00:00.000Z', finishedAt: '2026-12-10T09:01:13.000Z', elapsedMs: 73000,
    totalUnits: 12, failedUnits: 0, publishedUnits: 12, selected: ['demo.file'], order: ['demo.file'],
    groups: [], recordCount: 42, vertex: null, updatedAt: '2026-12-10T09:01:13.000Z', remainingMs: null, agentUsage: null,
  },
];

const index = {
  groups: [
    { name: 'architecture', labels: { en: 'Architecture', ru: 'Архитектура' }, parent: null },
    { name: 'code', labels: { en: 'Code', ru: 'Код' }, parent: null },
    { name: 'operations', labels: { en: 'Operations', ru: 'Процессы' }, parent: null },
  ],
  kinds: [
    { key: 'demo.decision', one: 'Decision', many: 'Decisions', definition: 'An accepted choice recorded for the product.', group: 'architecture', count: 7, inProduct: true, templatePolicy: 'optional', entryId: 'entry-decisions' },
    { key: 'demo.file', one: 'File', many: 'Files', definition: 'A source file of a connected repository.', group: 'code', count: 42, inProduct: true, templatePolicy: 'optional', entryId: 'entry-files' },
    { key: 'demo.symbol', one: 'Symbol', many: 'Symbols', definition: 'A named declaration inside a file.', group: 'code', count: 18, inProduct: true, templatePolicy: 'optional', entryId: 'entry-symbols' },
    { key: 'demo.runbook', one: 'Runbook', many: 'Runbooks', definition: 'A procedure for operating the product.', group: 'operations', count: 2, inProduct: true, templatePolicy: 'optional', entryId: 'entry-runbooks' },
  ],
};

const demoBase = '/__storybook_screen__';
const fillPlan = {
  selectedKinds: ['demo.file'], requestedKinds: ['demo.file'], order: [], units: [], kinds: [], added: [],
  plugins: [], errors: [], needsAgent: [], skipped: [], pluginsOnly: false,
};

function MockServer({ mode, children }: { readonly mode: Mode; readonly children: ReactNode }): ReactElement | null {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const previousFetch = globalThis.fetch;
    const mock = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith(demoBase + '/')) return previousFetch(input, init);
      const path = url.pathname.slice(demoBase.length);
      if (mode === 'failed') return Response.json({ message: 'The store is unavailable' }, { status: 503 });
      if (path === '/api/problems') return Response.json({ open: mode === 'empty' ? 0 : 3, closed: 0, dismissed: 0, sections: [] });
      if (path === '/api/status') {
        const fill = mode === 'running'
          ? { state: 'running', runPhase: 'running', runId: 'fill-live' }
          : { state: 'idle' };
        return Response.json({ publication: 'published', filled: mode !== 'empty', incomplete: false, fill });
      }
      if (path === '/api/fill-runs/fill-live') {
        return Response.json({
          run: {
            ...runs[0], runId: 'fill-live', state: 'running', phase: 'running', final: false,
            finishedAt: null, publishedUnits: 3, totalUnits: 4,
            units: [
              { id: 'source-files', phase: 'succeeded' }, { id: 'decisions', phase: 'succeeded' },
              { id: 'runbooks', phase: 'succeeded' }, { id: 'declarations', phase: 'running' },
            ],
            events: [],
          },
        });
      }
      if (path === '/api/fill-plans') return Response.json({ plan: fillPlan });
      if (path === '/graphql') {
        const { query = '' } = typeof init?.body === 'string' ? JSON.parse(init.body) as { query?: string } : {};
        if (query.includes('fillRuns')) return Response.json({ data: { fillRuns: mode === 'empty' ? [] : runs } });
        if (query.includes('fillPlan')) return Response.json({ data: { fillPlan } });
      }
      return Response.json({ message: 'Unexpected fixture request' }, { status: 404 });
    }) as typeof fetch;
    globalThis.fetch = mock;
    setReady(true);
    return () => { if (globalThis.fetch === mock) globalThis.fetch = previousFetch; };
  }, [mode]);
  return ready ? <ChangeStreamEnabled.Provider value={false}>{children}</ChangeStreamEnabled.Provider> : null;
}

function contextOf(section: SectionContext['section'], data: unknown): SectionContext {
  return {
    section, data, language: 'en', base: demoBase, busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    quiet: () => undefined, renderSection: () => null, product: 'atlas', navigation, pageName: null,
  };
}

function Screen({ children }: { readonly children: ReactNode }): ReactElement {
  return <ShellDocument><ShellContent><PageArticle><Stack gap={4}>{children}</Stack></PageArticle></ShellContent></ShellDocument>;
}

const overviewSection = { id: 'overview', component: 'product-overview', params: {}, title: { en: 'Overview' }, on: 'query' } as unknown as SectionContext['section'];
const catalogueSection = { id: 'catalogue', component: 'catalogue', params: {}, title: { en: 'Catalogue' }, on: 'query' } as unknown as SectionContext['section'];

function OverviewStory({ mode }: { readonly mode: Mode }): ReactElement {
  return <MockServer mode={mode}><Screen><ProductOverviewSection context={contextOf(overviewSection, {})} /></Screen></MockServer>;
}

function CatalogueStory({ mode, data }: { readonly mode: Mode; readonly data: typeof index | null }): ReactElement {
  return <MockServer mode={mode}><Screen><CatalogueSection context={contextOf(catalogueSection, data)} /></Screen></MockServer>;
}

export const OverviewFilledLight: Story = {
  globals: { theme: 'light' },
  render: () => <OverviewStory mode="filled" />,
};

export const OverviewFilledDark: Story = {
  globals: { theme: 'dark' },
  render: () => <OverviewStory mode="filled" />,
};

export const OverviewEmpty: Story = {
  render: () => <OverviewStory mode="empty" />,
};

export const OverviewFailed: Story = {
  globals: { theme: 'dark' },
  render: () => <OverviewStory mode="failed" />,
};

export const OverviewRunning: Story = {
  globals: { theme: 'dark' },
  render: () => <OverviewStory mode="running" />,
};

export const CatalogueFilledLight: Story = {
  globals: { theme: 'light' },
  render: () => <CatalogueStory mode="filled" data={index} />,
};

export const CatalogueFilledDark: Story = {
  globals: { theme: 'dark' },
  render: () => <CatalogueStory mode="filled" data={index} />,
};

export const CatalogueEmpty: Story = {
  render: () => <CatalogueStory mode="empty" data={{ groups: [], kinds: [] }} />,
};

export const CatalogueLoading: Story = {
  render: () => <CatalogueStory mode="filled" data={null} />,
};

export const KindsAndStats: Story = {
  render: () => (
    <Screen>
      <StatsStripSection context={contextOf(
        {
          id: 'stats',
          component: 'stats-strip',
          params: { counters: [
            { label: { en: 'Kinds', ru: 'Виды' }, path: 'counts.kinds' },
            { label: { en: 'Entities', ru: 'Сущности' }, path: 'counts.entities' },
            { label: { en: 'Edges', ru: 'Связи' }, path: 'counts.edges' },
          ] },
          title: { en: 'Health' }, on: 'query',
        } as unknown as SectionContext['section'],
        { counts: { kinds: 26, entities: 1284, edges: 3921 } },
      )} />
      <KindsSection context={contextOf(
        { id: 'kinds', component: 'kinds', params: {}, title: { en: 'Kinds' }, on: 'query' } as unknown as SectionContext['section'],
        { kinds: navigation.kinds },
      )} />
    </Screen>
  ),
};
