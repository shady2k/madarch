import { useEffect, useState, type ReactNode } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { z } from 'zod';
import type { FillStep } from '../../../../src/model/fill-step-view.js';
import { loginCode } from '../../../../src/operations/credentials.js';
import '../i18n.js';
import { SignIn } from '../login-screen.js';
import { reportOffline, setConnectionProbe } from '../connection.js';
import { AgentJournalSection } from './agent-journal.js';
import { BarsSection } from './bars.js';
import { ChangeStreamEnabled, type AgentChoice, type AgentOffer, type ConfirmableFillPlanView, type FillRunDetail, type ProductSettingsAnswer } from './command.js';
import { ConnectionBanner } from './connection-banner.js';
import { MermaidPane } from './diagram-panes/mermaid-pane.js';
import { DiagramShell, type DiagramStatus } from './diagram-shell.js';
import { FillEntry } from './fill-entry.js';
import { FillKindSection } from './fill-kind.js';
import { FirstRunSection } from './first-run.js';
import { LogsSection } from './logs.js';
import { MissingManifest } from './missing-manifest.js';
import { PrepareSection } from './prepare.js';
import { ProblemsSection } from './problems.js';
import { RepositoriesSection } from './repositories.js';
import { RunSection } from './run.js';
import { RunIndicator } from './run-indicator.js';
import { RunsSection } from './runs.js';
import { SettingsSection } from './settings.js';
import { TreemapSection } from './treemap.js';
import type { SectionContext } from './types.js';
import { ShellContent, ShellDocument } from './ui/shell.js';
import { InlineGroup, PageArticle, PageTitle, Paragraph, SectionTitle, Stack } from './ui/typography.js';

const meta = { title: 'v4/Product workflows', parameters: { docs: { story: { inline: false } } } } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;
type Mode = 'loading' | 'empty' | 'filled';

const base = '/__storybook_workflows__';
const moment = '2026-01-12T10:00:00.000Z';
const product = { id: 'sample', name: 'Sample project' };
const isolation = { capable: true, reason: '' };
const file = 'sample.file';
const documentKind = 'sample.document';
const names = { [file]: 'Source files', [documentKind]: 'Documents' };

function contextOf(component: SectionContext['section']['component'], params = {}, data: unknown = null, variables = {}): SectionContext {
  return {
    section: { id: component, alias: component, component, on: 'root', params, line: 1, replace: false },
    data, variables, base, language: 'en', busy: false, open: () => undefined, reload: () => undefined, renderSection: () => null,
    pageName: null, product: product.name,
    machine: { pluginIsolation: isolation, pluginsUnconfined: null, reload: () => undefined },
    navigation: {
      product: product.name, groups: [], purposes: [],
      kinds: [
        { kind: file, one: 'Source file', many: names[file], definition: 'A file in a repository.', taken: true, authored: false, group: 'code', nav: null, purpose: null, audience: null, count: 3, entryId: 'files' },
        { kind: documentKind, one: 'Document', many: names[documentKind], definition: 'A page of project documentation.', taken: true, authored: false, group: 'architecture', nav: null, purpose: null, audience: null, count: 2, entryId: 'documents' },
      ],
    },
  };
}

const emptyChanges: FillStep['changes'] = { availability: 'unavailable', created: [], updated: [], retired: [] };
const stepDefaults = {
  stage: 'publish', state: 'ready', outcome: null, dependsOn: [], reuse: null, wait: null, addedCheck: null,
  executorType: 'plugin', changes: emptyChanges, attempt: 0, attemptLimit: 3, attemptReason: null,
} satisfies Partial<FillStep>;

const planSteps = [
  { ...stepDefaults, stepKey: 'files', unitId: 'files', order: 0, plugin: 'index', kind: file },
  { ...stepDefaults, stepKey: 'pages', unitId: 'pages', order: 1, plugin: 'docs', kind: documentKind },
  { ...stepDefaults, stepKey: 'links', unitId: 'links', order: 2, state: 'waiting', plugin: 'links', kind: documentKind, dependsOn: ['files', 'pages'] },
] satisfies FillStep[];

const plan = {
  planDigest: 'sample-plan', executor: { agent: null, model: null, reasoning: null },
  selectedKinds: [file, documentKind], requestedKinds: [file, documentKind], order: [file, documentKind],
  steps: planSteps, units: planSteps.map(({ plugin, kind }) => ({ plugin, kind })),
  stepCounters: { total: 3, pending: 0, ready: 2, waiting: 1, running: 0, settled: 0 },
  runnableCount: 3, planningClosed: true, added: [], errors: [], skipped: [], needsAgent: [], emptyKinds: [], pluginsOnly: true,
  plugins: [
    { name: 'index', labels: { en: 'Source indexer' }, agent: false },
    { name: 'docs', labels: { en: 'Markdown scanner' }, agent: false },
    { name: 'links', labels: { en: 'Link checker' }, agent: false },
  ],
  kinds: [file, documentKind].map(kind => ({
    kind, applicability: { kind, state: 'applicable', reason: '', evidence: [], contested: false }, fields: [], agentFields: [],
  })),
} satisfies ConfirmableFillPlanView;

function change(vertexUid: string) {
  return {
    kind: file, vertexUid,
    journal: { runId: 'sample-fill', unitId: 'files', generation: 1, operationUid: vertexUid, assertionUid: `assert-${vertexUid}` },
  };
}

const activeRun = {
  runId: 'sample-fill', state: 'running', phase: 'running', final: false, startedAt: moment,
  updatedAt: moment, finishedAt: null, elapsedMs: 42000, remainingMs: null, vertex: null,
  selected: plan.selectedKinds, order: plan.order, groups: [], publishedUnits: 1, publishedEntities: 3, publishedRelations: 0, events: [], records: 3, agentUsage: null,
  units: [{ unitId: 'files', stage: 'publish', scope: file, status: 'succeeded', phase: 'succeeded', generation: 1, attempts: 1 }],
  runnableCount: 4, planningClosed: true,
  stepCounters: { total: 4, pending: 0, ready: 0, waiting: 1, running: 2, settled: 1 },
  steps: [
    { ...planSteps[0]!, state: 'settled', attempt: 1, outcome: 'completed',
      changes: { availability: 'complete', created: [change('guide.ts')], updated: [change('reader.ts')], retired: [change('old-index.ts')] },
      checkResult: { scope: 'Repository source files', reason: 'Paths and content dates verified.' } },
    { ...planSteps[1]!, state: 'running', attempt: 1 },
    { ...planSteps[2]!, wait: { reason: 'Waiting for prerequisite steps to settle.' } },
    { ...planSteps[2]!, stepKey: 'check', unitId: 'check', order: 3, state: 'running', attempt: 1, dependsOn: ['files'],
      addedCheck: { bySteps: ['files'], reason: 'Recheck links after the file moved.' } },
  ],
} satisfies FillRunDetail;

const sampleAgent = { id: 'sample-agent', label: 'Sample writer', model: 'standard' };
const agentOffer = {
  ...sampleAgent, installed: true, auth: 'configured', authSource: 'adapter', authDetail: '',
  where: '/examples/bin/sample-agent', version: '1.0', install: null,
} satisfies AgentOffer;
const model = {
  configId: 'model', name: 'Model', current: sampleAgent.model,
  values: [{ value: 'standard', name: 'Standard' }, { value: 'extended', name: 'Extended' }],
} satisfies AgentChoice;
const settings = {
  product, language: 'en', folder: '/examples/sample', store: '/examples/sample/store', chosenAgent: null, agentNames: {},
  roles: { defaultRole: 'reader', defaultPair: null, roles: [] },
  bounds: { turns: 8, minutes: 5, toolCalls: 30, writeAttempts: 3, maxDomains: 4, editorialRequestsPerPage: 1 },
  pauseAfterTokens: null, tokenCap: null, retries: null, busy: false,
} satisfies ProductSettingsAnswer;

function fixture(path: string, mode: Mode): unknown {
  const filled = mode === 'filled';
  switch (path) {
    case '/api/product': return product;
    case '/api/product-settings': return filled ? { ...settings, chosenAgent: sampleAgent } : settings;
    case '/api/settings': return { role: 'reader', roles: ['reader', 'editor'], pluginIsolation: isolation, pluginsUnconfined: null };
    case '/api/agents': return { agents: filled ? [agentOffer] : [], chosen: null };
    case '/api/agent-choices': return { agent: sampleAgent, choices: { model, reasoning: null } };
    case '/api/status': return { publication: 'published', filled, manifest: filled ? 'ok' : 'not-filled', fill: { state: 'idle' } };
    case '/api/fill-plans': return { plan };
    case '/api/fill-runs': return { runs: filled ? [{ ...activeRun, totalUnits: 4, failedUnits: 0, recordCount: 3 }] : [] };
    case '/api/fill-runs/sample-fill': return { run: activeRun };
    case '/api/graph-verdicts': return { file: 'sample.json', budgets: { itemsPerRun: 20, modelCallsPerRun: 5 }, cached: false, total: 0, offset: 0, limit: 20, rows: [] };
    case '/api/pairing-requests': return { data: [] };
    case '/api/access-tokens': return { catalogueKinds: [file], data: filled ? [{
      id: 'sample-grant', name: 'Read-only export', rights: { actions: ['read'], product: product.name, kinds: [file] },
      expiresAt: '2027-01-12T10:00:00Z', revokedAt: null, lastUsedAt: moment,
    }] : [] };
    case '/api/sources': return { documents: [], truncated: [], repositories: filled ? [
      { name: 'documentation', present: true, filled: true }, { name: 'examples', present: false, filled: false },
    ] : [] };
    case '/api/problems': {
      const category = { rule: 'sample-link', kind: documentKind, section: 'documents', sonar: 'sample-link', severity: 'major' };
      const problem = {
        ...category, id: 'guide-link', identity: 'guide-link', closed: false,
        place: { label: 'guide.md', href: null, key: null }, entity: null, evidence: [],
        scope: null, page: null, pageTitle: null, statement: null, sentence: 'A link points to a missing page.',
        target: null, text: { code: 'sample-link' }, file: 'guide.md', line: 12, by: null, at: null,
      };
      return {
        problems: filled ? [problem] : [], categories: filled ? [{ ...category, label: { en: 'Broken reference' }, count: 1, open: 1, closed: 0 }] : [],
        sections: {}, open: filled ? 1 : 0, closed: 0, dismissed: 0, notes: [],
      };
    }
    case '/graphql': return { data: { logs: {
      entries: filled ? [{ id: 'sample-log', at: Date.parse(moment), level: 'info', source: 'fill', run: activeRun.runId, unit: 'files',
        message: 'Indexed 3 files', code: null, arguments: {}, quoted: false, file: null, line: null, path: null, detail: null, cut: false, fields: {} }] : [],
      more: false, scanned: filled ? 1 : 0, truncated: false, runs: [activeRun.runId], sources: ['fill'], levels: ['info'],
    } } };
    default: return undefined;
  }
}

function Scenario({ mode, children }: { mode: Mode; children: ReactNode }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const previous = globalThis.fetch;
    const intercept = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin !== location.origin || !url.pathname.startsWith(base + '/')) return previous(input, init);
      if (mode === 'loading') return new Promise<Response>((_, reject) => {
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        if (signal?.aborted) reject(signal.reason);
        else signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
      const body = fixture(url.pathname.slice(base.length), mode);
      return body === undefined ? Response.json({ message: 'No sample response' }, { status: 404 }) : Response.json(body);
    }, { preconnect: previous.preconnect });
    globalThis.fetch = intercept;
    setReady(true);
    return () => { if (globalThis.fetch === intercept) globalThis.fetch = previous; };
  }, [mode]);
  return ready ? <ChangeStreamEnabled.Provider value={false}>{children}</ChangeStreamEnabled.Provider> : null;
}

const confirmationCode = 'A'.repeat(43);
const confirmationBody = z.strictObject({ code: loginCode });
const localSignInBody = z.strictObject({});

function LoginScenario({ code }: { readonly code: string | null }) {
  const [ready, setReady] = useState(false);
  const [destination, setDestination] = useState<string | null>(null);
  useEffect(() => {
    const previous = globalThis.fetch;
    const intercept = Object.assign(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(input instanceof Request ? input.url : String(input), location.href);
      if (url.origin !== location.origin || (url.pathname !== '/api/login' && url.pathname !== '/api/auth/local')) return previous(input, init);
      const request = new Request(input instanceof Request ? input : url, init);
      if (request.method !== 'POST') return new Response(null, { status: 405 });
      if (request.headers.get('content-type') !== 'application/json') return new Response(null, { status: 415 });
      const body: unknown = await request.json().catch(() => undefined);
      if (url.pathname === '/api/login') {
        const parsed = confirmationBody.safeParse(body);
        if (!parsed.success) return new Response(null, { status: 400 });
        if (parsed.data.code !== confirmationCode) return new Response(null, { status: 401 });
      } else if (!localSignInBody.safeParse(body).success) {
        return new Response(null, { status: 400 });
      }
      return new Response(null, { status: 204 });
    }, { preconnect: previous.preconnect });
    globalThis.fetch = intercept;
    setReady(true);
    return () => { if (globalThis.fetch === intercept) globalThis.fetch = previous; };
  }, []);
  if (!ready) return null;
  return destination === null
    ? <SignIn code={code} next="/products/sample" navigate={setDestination} />
    : <Screen><PageTitle>{destination === '/' ? 'Products' : product.name}</PageTitle><Paragraph role="status">Signed in</Paragraph></Screen>;
}

function Screen({ children }: { children: ReactNode }) {
  return <ShellDocument><ShellContent><PageArticle><Stack grid gap={5}>{children}</Stack></PageArticle></ShellContent></ShellDocument>;
}

const mermaid = { id: 'mermaid', label: 'Mermaid' } as const;
const answer = {
  format: 'mermaid', entity: { id: 'sample', kind: 'system', label: 'Library' }, depth: 1, folded: 0, truncated: false,
  source: 'flowchart LR\n  Catalogue:::madarch-kind-0 --> Index:::madarch-kind-1\n  Index --> Storage:::madarch-kind-2',
} as const;
const chartData = {
  files: [{ path: 'guide.md', language: 'Markdown', lines: 120 }, { path: 'core/index.ts', language: 'TypeScript', lines: 170 }],
  groups: [{ key: 'Markdown', value: 1 }, { key: 'TypeScript', value: 1 }],
};

function Visualizations({ status }: { status: DiagramStatus }) {
  return <Screen>
    <DiagramShell engines={[mermaid]} engine={mermaid} onEngineChange={() => undefined} renderKey="sample-library"
      title="Library" status={status} emptyText="No relationships yet"
      render={(_fullscreen, onDraw, onFailure) => status === 'ready'
        ? <MermaidPane answer={answer} onDraw={onDraw} onFailure={onFailure} open={() => undefined} /> : null} />
    {status === 'loading' ? null : <>
      <SectionTitle>Source files by size</SectionTitle>
      <TreemapSection context={contextOf('treemap', { path: 'files', pathPath: 'path', valuePath: 'lines', languagePath: 'language' }, status === 'ready' ? chartData : {})} />
      <SectionTitle>Files by language</SectionTitle>
      <BarsSection context={contextOf('bars', { path: 'groups', valuePath: 'value' }, status === 'ready' ? chartData : {})} />
    </>}
  </Screen>;
}

function FillHistory({ mode }: { mode: Mode }) {
  return <Scenario mode={mode}><Screen>
    <InlineGroup><FillEntry open={() => undefined} /><FillKindSection context={contextOf('fill-kind', {}, { name: file })} />
      {mode === 'filled' ? <RunIndicator live run={activeRun} open={() => undefined} /> : null}</InlineGroup>
    <SectionTitle>Runs</SectionTitle>
    <RunsSection context={contextOf('runs')} />
    {mode === 'empty' ? null : <RunSection context={contextOf('run', {}, null, { run: activeRun.runId })} />}
  </Screen></Scenario>;
}

function Diagnostics({ mode }: { mode: Mode }) {
  const journal = {
    runs: [activeRun.runId], selectedRun: activeRun.runId, questions: [],
    attempts: mode !== 'filled' ? [] : [{ id: 'attempt-1', unit: 'files', number: 1, dropped: 0, changes: [],
      entries: [{ position: 1, kind: 'plan-step', state: 'completed', tool: null, label: 'Check evidence', path: null }] }],
  };
  return <Scenario mode={mode}><Screen>
    <ProblemsSection context={contextOf('problem-actions')} />
    <LogsSection context={contextOf('logs')} />
    {mode === 'loading' ? null : <AgentJournalSection context={contextOf('agent-journal', {}, journal)} entity={undefined} />}
  </Screen></Scenario>;
}

function ProductSettings({ mode }: { mode: Mode }) {
  return <Scenario mode={mode}><Screen>
    <SettingsSection context={contextOf('settings-form')} />
    <SectionTitle>Repositories</SectionTitle>
    <RepositoriesSection context={contextOf('repositories')} />
  </Screen></Scenario>;
}

function Offline() {
  useEffect(() => {
    const restore = setConnectionProbe(() => Promise.reject());
    reportOffline();
    return restore;
  }, []);
  return <Screen><ConnectionBanner lastDataAt={Date.parse(moment)} /></Screen>;
}

export const VisualizationsLight: Story = { render: () => <Visualizations status="ready" /> };
export const VisualizationsDark: Story = { globals: { theme: 'dark' }, render: () => <Visualizations status="ready" /> };
export const DiagramLoading: Story = { render: () => <Visualizations status="loading" /> };
export const VisualizationsEmpty: Story = { render: () => <Visualizations status="empty" /> };
export const Preparation: Story = { render: () => <Scenario mode="filled"><Screen><PrepareSection context={contextOf('prepare', {}, null, { kinds: plan.selectedKinds.join(',') })} /></Screen></Scenario> };
export const ActiveFillLight: Story = { render: () => <FillHistory mode="filled" /> };
export const ActiveFillDark: Story = { globals: { theme: 'dark' }, render: () => <FillHistory mode="filled" /> };
export const FillLoading: Story = { render: () => <FillHistory mode="loading" /> };
export const NoRuns: Story = { render: () => <FillHistory mode="empty" /> };
export const DiagnosticsLight: Story = { render: () => <Diagnostics mode="filled" /> };
export const DiagnosticsDark: Story = { globals: { theme: 'dark' }, render: () => <Diagnostics mode="filled" /> };
export const DiagnosticsLoading: Story = { render: () => <Diagnostics mode="loading" /> };
export const DiagnosticsEmpty: Story = { render: () => <Diagnostics mode="empty" /> };
export const SettingsLight: Story = { render: () => <ProductSettings mode="filled" /> };
export const SettingsDark: Story = { globals: { theme: 'dark' }, render: () => <ProductSettings mode="filled" /> };
export const SettingsLoading: Story = { render: () => <ProductSettings mode="loading" /> };
export const SettingsEmpty: Story = { render: () => <ProductSettings mode="empty" /> };
export const FirstFill: Story = { render: () => <Scenario mode="empty"><Screen><FirstRunSection context={contextOf('first-run')} /></Screen></Scenario> };
export const ManifestMissing: Story = { render: () => <Screen><MissingManifest product={product.name} status={{
  fill: { state: 'idle' }, publication: 'pending', manifest: 'no-manifest', manifestFile: 'catalogue.yaml',
}} /></Screen> };
export const ConnectionLost: Story = { globals: { theme: 'dark' }, render: () => <Offline /> };
export const SignInWithLink: Story = {
  render: () => <LoginScenario code={confirmationCode} />,
};
export const SignInWithoutLink: Story = {
  globals: { theme: 'dark' },
  render: () => <LoginScenario code={null} />,
};
