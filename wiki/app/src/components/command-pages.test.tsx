
/**
 * The command pages with mocked command reads (decision 0036, section 7): the fill page's catalogue, its search, the
 * dependency the server adds, the agent and its cap, and the run page's progress, controls and readable log. The route
 * answers here are the ones `/api/fill-plans`, `/api/agents`, `/api/fill-runs` and the run's controls give.
 */
import { afterAll, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { EventSource?: unknown }).EventSource = undefined;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { PageView } = await import('../page.js');
const { TooltipProvider } = await import('./ui/tooltip.js');
const { setWikiLanguage } = await import('../i18n.js');
const { reportOffline, reportOnline } = await import('../connection.js');
const { ADDRESS_EVENT } = await import('../address.js');

afterAll(() => { GlobalRegistrator.unregister(); });

type Section = Parameters<typeof PageView>[0]['composition']['sections'][number];

function section(id: string, component: string, params: Record<string, unknown>): Section {
  return { id, component, on: 'subject', replace: false, params, line: 1, alias: `s_${id}` } as Section;
}

const NAVIGATION = {
  product: 'Portal',
  groups: [
    { name: 'demo.code', labels: { en: 'Code', ru: 'Код' }, short: null, open: false, parent: null },
    { name: 'demo.docs', labels: { en: 'Documents', ru: 'Документы' }, short: null, open: false, parent: null },
  ],
  kinds: [
    { kind: 'demo.alpha', one: 'Файл', many: 'Файлы', definition: 'Файл кода', taken: true, authored: false, group: 'demo.code', nav: null, count: 2, entryId: 'e1', purpose: null, audience: null },
    { kind: 'demo.beta', one: 'Термин', many: 'Термины', definition: 'Термин продукта', taken: false, authored: false, group: 'demo.docs', nav: null, count: 0, entryId: 'e2', purpose: null, audience: null },
    { kind: 'demo.gamma', one: 'Сценарий', many: 'Сценарии', definition: 'Сценарий продукта', taken: true, authored: false, group: 'demo.docs', nav: null, count: 3, entryId: 'e3', purpose: null, audience: null },
  ],
  purposes: [],
};

/** The catalogue's own index (ALX-3059) as the section's query answers it, built from the fixture's navigation. */
function indexOf(navigation: typeof NAVIGATION) {
  return {
    kinds: navigation.kinds.map((one) => ({
      key: one.kind, one: one.one, many: one.many, definition: one.definition, group: one.group,
      count: one.count, inProduct: one.taken, templatePolicy: one.taken ? 'page' : 'none', entryId: one.taken ? one.entryId : null,
    })),
    groups: navigation.groups,
  };
}

const applicabilityFor = (kind: string) => ({ kind, state: 'not-searched' as const, reason: '', evidence: [], contested: false });

const ALPHA = { kind: 'demo.alpha', applicability: applicabilityFor('demo.alpha'), fields: [{ field: 'path', producers: ['disk'] }], agentFields: [] };
const BETA = { kind: 'demo.beta', applicability: applicabilityFor('demo.beta'), fields: [{ field: 'definition', labels: { en: 'Definition', ru: 'Определение' }, producers: ['agent-fill'] }], agentFields: ['definition'], agentOnly: true };
const GAMMA = { kind: 'demo.gamma', applicability: applicabilityFor('demo.gamma'), fields: [{ field: 'title', producers: ['disk'] }, { field: 'definition', labels: { en: 'Definition', ru: 'Определение' }, producers: ['agent-fill'] }], agentFields: ['definition'] };

const ALL_PLAN = {
  steps: [],
  selectedKinds: ['demo.alpha', 'demo.beta', 'demo.gamma'], order: ['disk', 'agent-fill'],
  units: [{ plugin: 'disk', kind: 'demo.alpha' }, { plugin: 'agent-fill', kind: 'demo.beta' }, { plugin: 'disk', kind: 'demo.gamma' }, { plugin: 'agent-fill', kind: 'demo.gamma' }],
  kinds: [ALPHA, BETA, GAMMA],
  needsAgent: [{ kind: 'demo.beta', fields: ['definition'] }, { kind: 'demo.gamma', fields: ['definition'] }],
  errors: [], skipped: [], emptyKinds: [], requestedKinds: ['demo.alpha', 'demo.beta', 'demo.gamma'], added: [], pluginsOnly: false,
  planDigest: 'plan-digest-1', executor: { agent: null, model: null, reasoning: null },
};

/** One press as `/api/fill-plans` and `/api/fill-runs` take it (ALX-4105). */
interface PlanRequest {
  readonly selected?: readonly string[];
  readonly pluginsOnly?: boolean;
  readonly agent?: string | null;
  readonly model?: string | null;
  readonly reasoning?: string | null;
  readonly tokenCap?: number | null;
  readonly retries?: number | null;
  readonly planDigest?: string;
}

/**
 * The digest a route answers for a press (ALX-4105): the server's digest covers the selection, the inputs and the executor,
 * so the fixture derives it from the request body itself. A press whose body and digest disagree confirms another plan, and
 * the fixture refuses it the way the server does, which is what makes a stale digest fail a test instead of passing one.
 */
function digestOf(request: PlanRequest | undefined, generation = planGeneration): string {
  return `plan-digest-${String(generation)}:${JSON.stringify({
    selected: request?.selected ?? [],
    pluginsOnly: request?.pluginsOnly === true,
    agent: request?.agent ?? null,
    model: request?.model ?? null,
    reasoning: request?.reasoning ?? null,
    tokenCap: request?.tokenCap ?? null,
    retries: request?.retries ?? null,
  })}`;
}

function planFor(request: PlanRequest = {}) {
  const selected = request.selected ?? [];
  const pluginsOnly = request.pluginsOnly === true;
  const common = { steps: [], emptyKinds: [], requestedKinds: selected, added: [] as { kind: string; neededBy: string }[], pluginsOnly, errors: [] as unknown[], skipped: [] as { kind: string; fields: string[]; reason: string }[], planDigest: digestOf(request), executor: { agent: request.agent ?? null, model: request.model ?? null, reasoning: request.reasoning ?? null } };
  if (selected.length === 3) return { plan: { ...ALL_PLAN, ...common } };
  if (selected.includes('demo.gamma')) {
    return { plan: { ...common, selectedKinds: ['demo.alpha', 'demo.gamma'], order: ['disk', 'agent-fill'], units: [], kinds: [ALPHA, GAMMA], needsAgent: [{ kind: 'demo.gamma', fields: ['definition'] }], added: [{ kind: 'demo.alpha', neededBy: 'demo.gamma' }] } };
  }
  if (selected.includes('demo.beta')) {
    return { plan: { ...common, selectedKinds: ['demo.beta'], order: pluginsOnly ? [] : ['agent-fill'], units: [], kinds: [BETA], needsAgent: [{ kind: 'demo.beta', fields: ['definition'] }], skipped: [{ kind: 'demo.beta', fields: ['definition'], reason: 'no producer in the manifest' }] } };
  }
  return { plan: { ...common, selectedKinds: ['demo.alpha'], order: ['disk'], units: [], kinds: [ALPHA], needsAgent: [] } };
}

const RUN = {
  steps: [],
  runId: 'fill-run-1', state: 'running', phase: 'running', final: false, startedAt: new Date(Date.now() - 5000).toISOString(), updatedAt: new Date().toISOString(), finishedAt: null,
  elapsedMs: 5000, remainingMs: 2500, selected: ['demo.alpha'], order: ['demo.alpha'], vertex: null,
  groups: [
    { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 2, total: 3, state: 'running', phase: 'running' },
    // A producer with no planned unit: a plugins-only run's agent row, which the page must not draw.
    { kind: 'demo.gamma', group: 'docs', plugin: 'agent-fill', done: 0, total: 0, state: 'planned', phase: 'waiting' },
  ],
  units: [
    { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
    { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:b', status: 'published', phase: 'done', generation: 1, attempts: 1 },
    { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:c', status: 'running', phase: 'running', generation: 1, attempts: 1 },
  ],
  events: [
    { seq: 1, at: new Date(Date.now() - 5000).toISOString(), stage: '', unitId: '', type: 'run-started', summary: 'the run started 2 stages: disk:demo.alpha' },
    { seq: 2, at: new Date(Date.now() - 4000).toISOString(), stage: 'disk:demo.alpha', unitId: 'disk:demo.alpha', type: 'unit-published', summary: 'disk:demo.alpha published 12 facts under /work/product/madarch/catalog.yaml 0123456789abcdef0123456789abcdef01234567' },
    { seq: 3, at: new Date(Date.now() - 3000).toISOString(), stage: 'disk:demo.alpha', unitId: 'disk:demo.alpha', type: 'unit-retried', summary: 'disk:demo.alpha failed: /product/src/plugin/cgroup.ts:1: the cgroup does not hand the cpu, memory, pids controllers to its children (cgroup.subtree_control holds nothing); the attempt is retried' },
    // The same retry again: the journal says one line with its count, never four identical rows.
    { seq: 4, at: new Date(Date.now() - 2000).toISOString(), stage: 'disk:demo.alpha', unitId: 'disk:demo.alpha', type: 'unit-retried', summary: 'disk:demo.alpha failed: /product/src/plugin/cgroup.ts:1: the cgroup does not hand the cpu, memory, pids controllers to its children (cgroup.subtree_control holds nothing); the attempt is retried' },
  ],
  records: 12, publishedUnits: 2, publishedEntities: 5, publishedRelations: 7, agentUsage: null,
  // The run's trace as its run view states it: the stage's own id and the time it took.
  summary: { wallMs: 29_000, steps: [{ step: 'plugin-turns', wallMs: 29_000 }] },
};

/** One agent unit's exchange, as madarch records it (madarch-64o5.88): its prompt, its steps, its files, its answer. */
const EXCHANGE = {
  run: 'fill-run-1', unit: 'agent-fill:demo.beta', agent: 'codex', model: 'gpt-5', session: 'session-1',
  startedAt: new Date(Date.now() - 5000).toISOString(), endedAt: new Date(Date.now() - 1000).toISOString(), durationMs: 4000, state: 'turned',
  given: {
    prompt: 'Fill the requested kind from its manifest definition.\nFiles available through ACP fs/read_text_file:\n/repo/docs/a.md\nTask: {"kind":"demo.beta"}\nOutput contract: {}',
    bytes: 190, cut: false, task: { kind: 'demo.beta' }, files: ['repo/docs/a.md'], filesTotal: 1,
  },
  steps: [
    { at: new Date(Date.now() - 4000).toISOString(), sessionUpdate: 'agent_thought_chunk', kind: 'thought', text: 'Читаю определение' },
    { at: new Date(Date.now() - 3000).toISOString(), sessionUpdate: 'tool_call', kind: 'tool-call', title: 'Читаю docs/a.md', tool: 'read', status: 'completed', path: '/repo/docs/a.md' },
  ],
  stepsDropped: 0,
  opened: [{ at: new Date(Date.now() - 3000).toISOString(), repository: 'repo', path: 'docs/a.md', bytes: 42 }],
  openedDropped: 0,
  returned: { text: '{"vertices":[],"end":{"state":"complete"}}', bytes: 43, cut: false },
  usage: { inputTokens: 300, outputTokens: 40, cachedWriteTokens: 25, cachedReadTokens: 75, totalTokens: 340, context: { used: 1200, size: 200000 }, turns: 1, reported: true },
  stop: 'end_turn', failure: null,
};

/** A kit bar's legend as the pairs a reader reads, in the order the rows stand: `Вход=220`. */
function legendPairs(bar: Element | null | undefined): string[] {
  return [...(bar?.querySelectorAll('[data-part="legend-item"]') ?? [])]
    .map((row) => `${row.querySelector('[data-part="legend-label"]')?.textContent ?? ''}=${row.querySelector('[data-part="legend-value"]')?.textContent ?? ''}`);
}

const requests: { path: string; method: string; body: unknown }[] = [];
let fillSelectionFailure: { status: number; body: unknown } | null = null;
let statusFillState = 'idle';
let runAnswer: unknown = RUN;
let planAnswer: unknown = null;
/** The fill plan's route answers 500, so a test reads the catalogue while the plan is unavailable. */
let planFailure = false;
/** The agents `/api/agents` offers and the one this product saved; both installed and signed in unless a test says otherwise. */
let agentOffers: { id: string; label: string; installed: boolean; auth: string; authSource: string; authDetail: string; where: string | null; version: string | null; install: null }[] = [
  { id: 'claude-code', label: 'Claude Code', installed: true, auth: 'configured', authSource: '/home/person/.claude/.credentials.json', authDetail: '', where: '/opt/claude', version: '1.0', install: null },
  { id: 'codex', label: 'Codex', installed: true, auth: 'configured', authSource: '/home/person/.codex/auth.json', authDetail: '', where: '/opt/codex', version: '2.0', install: null },
  { id: 'omp', label: 'omp', installed: false, auth: 'unknown', authSource: 'none', authDetail: '', where: null, version: null, install: null },
];
let savedAgent: { id: string; label: string } | null = null;
/**
 * The generation of the plan the routes answer, and whether it moved between the preview and the press (ALX-4105): a press
 * that names a digest the routes no longer prepare is refused, and the refusal happens once, as a moved catalogue does.
 */
let planGeneration = 1;
let planMovedOnStart = false;
/** What `/api/product-settings` answers, and a switch to hold it open while a test presses early (madarch-64o5.90). */
let productSettings: Record<string, unknown> = { pauseAfterTokens: 200_000 };
/** What `/api/settings` answers: this machine, not the product. */
let readerSettings: Record<string, unknown> = { role: 'everything', asked: true, roles: ['everything'], pluginsUnconfined: null, pluginIsolation: { capable: true, reason: 'plugins run isolated on this machine' } };
let holdSettings: (() => void) | null = null;
/** A held `/api/agent-choices` answer, so a test can switch agents while one is pending. */
let holdChoices: (() => void) | null = null;
/** A held `/api/fill-runs` answer, so a test can change the press while its start is on the way (ALX-4105). */
let holdStart: (() => void) | null = null;

function answer(_path: string, body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('a stopping run names the accepted stop and disables repeated presses', async () => {
  runAnswer = { ...RUN, state: 'cancelling', phase: 'cancelling', final: false, finishedAt: null };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-status-badge"]')?.textContent).toBe('Останавливается');
    expect(page.container.querySelector('[data-testid="run-stop"]')?.hasAttribute('disabled')).toBe(true);
  } finally { await page.close(); }
});

test('a successful run reads unmistakably finished at the top, with its end time', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 3, total: 3, state: 'published', phase: 'done' }],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:b', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:c', status: 'published', phase: 'done', generation: 1, attempts: 1 },
    ],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-status-badge"]')?.textContent).toBe('Завершён');
    expect(page.container.querySelector('[data-testid="fill-run-final"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="fill-run-ended"]')?.textContent).toContain('с');
    expect(page.container.querySelector('[data-testid="fill-run-ended"]')?.textContent).not.toContain('Завершён');
    expect(page.container.querySelector('[data-testid="fill-run-time"]')?.textContent).not.toContain('Осталось');
    expect(page.container.querySelector('[data-testid="fill-run-retry"]')).toBeNull();
    expect(page.container.textContent).not.toContain('done');
  } finally { await page.close(); }
});

test('a saved run explains an ACP restore failure and offers a fresh fill', async () => {
  // The reader answers the stored event without the bundle's location (madarch-64o5.200): the cause the page draws is the
  // failure's own words and the file a person can open, and no `/$bunfs/` path reaches the screen.
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 0,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'agent-fill', done: 0, total: 1, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'agent-fill:demo.alpha', stage: 'agent-fill:demo.alpha', scope: 'demo.alpha', status: 'failed', phase: 'failed', generation: 1, attempts: 1 }],
    events: [{
      seq: 1, at: new Date(Date.now() - 1000).toISOString(), stage: 'agent-fill:demo.alpha', unitId: 'agent-fill:demo.alpha', type: 'unit-failed',
      summary: 'agent-fill:demo.alpha failed: src/plugin/agent.ts:1: ACP context could not be restored with fixture-acp.',
    }],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const journal = page.container.querySelector('[data-testid="fill-run-journal"]');
    const cause = journal?.querySelector('[data-testid="fill-run-journal-cause"]')?.textContent;
    expect(cause).toContain('ACP context could not be restored with fixture-acp');
    expect(cause).toContain('Запустите новое заполнение для незавершённой работы');
    expect(journal?.textContent).not.toContain('bunfs');
    expect(journal?.textContent).not.toContain('madarch-linux-x64');
  } finally { await page.close(); }
});

test('a run that published nothing is failed, never partial', async () => {
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 0,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 0, total: 2, state: 'failed', phase: 'failed' }],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'failed', phase: 'failed', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:b', status: 'skipped', phase: 'skipped', skippedBecause: 'unit disk:demo.alpha failed', generation: 1, attempts: 1 },
    ],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-status-badge"]')?.textContent).toBe('Не удалось');
    expect(page.container.querySelector('[data-testid="fill-run-final"]')?.getAttribute('data-phase')).toBe('failed');
    expect(page.container.textContent).not.toContain('Частично');
  } finally { await page.close(); }
});

/**
 * The run page counts entities, never the engine's work units (madarch-64o5.106): an empty agent turn that spent its
 * tokens and wrote nothing says so with the cause it can state, and a run that wrote entities states what it created.
 */
const EMPTY_EXCHANGE = {
  ...EXCHANGE,
  steps: [],
  opened: [],
  given: { ...EXCHANGE.given, files: [], filesTotal: 0, prompt: 'Fill the requested kind from its manifest definition.\nTask: {"kind":"demo.beta"}' },
  returned: { text: '{"vertices":[],"end":{"state":"complete"}}', bytes: 43, cut: false },
};

const AGENT_PLAN = {
  steps: [],
  plugins: [{ name: 'agent-fill', labels: { en: 'Agent', ru: 'Агент' }, agent: true }, { name: 'disk', labels: { en: 'Disk', ru: 'Диск' }, agent: false }],
  selectedKinds: ['demo.beta'], requestedKinds: ['demo.beta'], added: [], order: ['agent-fill'], units: [{ plugin: 'agent-fill', kind: 'demo.beta' }],
  kinds: [{ ...BETA }], needsAgent: [{ kind: 'demo.beta', fields: ['definition'] }], errors: [], skipped: [], emptyKinds: [], pluginsOnly: false,
  planDigest: 'plan-digest-1', executor: { agent: null, model: null, reasoning: null },
};

/** One finished run whose agent unit published nothing: the answer the owner saw after 70 000 tokens. */
function emptyAgentRun(outcomes: readonly Record<string, unknown>[]): unknown {
  return {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: 0,
    selected: ['demo.beta'], order: ['demo.beta'],
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [], outcomes, agentExchanges: [EMPTY_EXCHANGE],
    events: [
      { seq: 1, at: new Date(Date.now() - 5000).toISOString(), stage: '', unitId: '', type: 'run-started', summary: 'the run started 1 stage: agent-fill:demo.beta' },
      { seq: 2, at: new Date(Date.now() - 1000).toISOString(), stage: 'agent-fill:demo.beta', unitId: 'agent-fill:demo.beta', type: 'unit-published', summary: 'agent-fill:demo.beta completed; accepted operations remain visible' },
    ],
  };
}

test('an agent run that wrote nothing says so with the cause, never «опубликовано»', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = emptyAgentRun([{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'empty', produced: 0 }]);
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не создано: агент не нашёл ни одной сущности');
    expect(page.container.querySelector('[data-testid="fill-run-group-result"]')?.textContent).toContain('Ничего не создано: агент не нашёл ни одной сущности');
    // The agent stated no reason, so the page says what it did with what it was handed: nothing opened, no tool call.
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')?.textContent).toBe('Агент не открыл ни одного файла и не сделал ни одного вызова инструментов.');
    const text = page.container.textContent ?? '';
    expect(text).not.toContain('Опубликовано');
    expect(text).not.toContain('единиц');
    expect(text).not.toContain('из 1');
  } finally { await page.close(); }
});

test('an agent run that wrote nothing states the reason its producer gave', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = emptyAgentRun([{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'abstained', produced: 0, reason: 'вид читает docs/domains/**/*.md, а таких файлов в продукте нет' }]);
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')?.textContent).toBe('Причина: вид читает docs/domains/**/*.md, а таких файлов в продукте нет');
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не создано: агент не нашёл ни одной сущности');
  } finally { await page.close(); }
});

test('a deterministic plugin that found nothing says so with its own reason', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: 0,
    selected: ['demo.alpha'], order: ['demo.alpha'], groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'demo.alpha', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [], outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'inapplicable', produced: 0, reason: 'В репозитории нет docs/domains' }],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не создано: плагин не нашёл ни одной сущности');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')?.textContent).toBe('Причина: В репозитории нет docs/domains');
    expect(page.container.textContent).not.toContain('единиц');
  } finally { await page.close(); }
});

test('a run that wrote entities counts them in the reader\'s words, per kind and in the title', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 2, records: 12,
    selected: ['demo.alpha', 'demo.gamma'], order: ['demo.alpha', 'demo.gamma'],
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.gamma', group: 'docs', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
    ],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'demo.alpha', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.gamma', stage: 'disk:demo.gamma', scope: 'demo.gamma', status: 'published', phase: 'done', generation: 1, attempts: 1 },
    ],
    entities: [{ plugin: 'disk', kind: 'demo.alpha', created: 3, updated: 1 }, { plugin: 'disk', kind: 'demo.gamma', created: 2, updated: 0 }],
    entityTotals: [{ kind: 'demo.alpha', created: 3, updated: 1 }, { kind: 'demo.gamma', created: 2, updated: 0 }],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'completed', produced: 12 }],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // One kind states its own label; several kinds state the entities themselves, each with the right plural form.
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Создано 5 сущностей, изменено 1 сущность');
    const lines = [...page.container.querySelectorAll('[data-testid="fill-run-group-result"]')].map((one) => one.textContent ?? '');
    expect(lines[0]).toContain('Файлы: создано 3, изменено 1');
    expect(lines[1]).toContain('Сценарии: создано 2');
    const text = page.container.textContent ?? '';
    expect(text).not.toContain('единиц');
    expect(text).not.toContain('Опубликовано');
  } finally { await page.close(); }
});

/**
 * A vertex two producers both asserted is one entity of the run (madarch-stm0.12): a files plugin and a Git plugin name
 * the same files, so their rows add to twice what the run wrote. The title counts each entity once and each producer's
 * own line keeps naming what it asserted.
 */
test('a run whose two producers asserted the same entities counts each one once in its title', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 2, records: 9,
    selected: ['demo.alpha'], order: ['demo.alpha'],
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.alpha', group: 'code', plugin: 'git', done: 1, total: 1, state: 'published', phase: 'done' },
    ],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'tree', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'git:demo.alpha', stage: 'git:demo.alpha', scope: 'tree', status: 'published', phase: 'done', generation: 1, attempts: 1 },
    ],
    entities: [{ plugin: 'disk', kind: 'demo.alpha', created: 2, updated: 0 }, { plugin: 'git', kind: 'demo.alpha', created: 2, updated: 0 }],
    entityTotals: [{ kind: 'demo.alpha', created: 2, updated: 0 }],
    outcomes: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // The two plugins asserted the same two files: the run wrote two entities, not the four its producer rows add to.
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Файлы: создано 2');
    const lines = [...page.container.querySelectorAll('[data-testid="fill-run-group-result"]')].map((one) => one.textContent ?? '');
    expect(lines[0]).toContain('Файлы: создано 2');
    expect(lines[1]).toContain('Файлы: создано 2');
  } finally { await page.close(); }
});

test('several kinds state the entities they wrote, with the Russian plural forms', async () => {
  const cases: readonly [number, string][] = [[1, 'Создано 1 сущность'], [2, 'Создано 2 сущности'], [5, 'Создано 5 сущностей'], [21, 'Создано 21 сущность']];
  for (const [created, words] of cases) {
    runAnswer = {
      ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: created,
      selected: ['demo.alpha', 'demo.gamma'], order: ['demo.alpha', 'demo.gamma'],
      groups: [
        { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
        { kind: 'demo.gamma', group: 'docs', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
      ],
      units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'demo.alpha', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
      entities: [{ plugin: 'disk', kind: 'demo.alpha', created, updated: 0 }, { plugin: 'disk', kind: 'demo.gamma', created: 0, updated: 1 }],
      entityTotals: [{ kind: 'demo.alpha', created, updated: 0 }, { kind: 'demo.gamma', created: 0, updated: 1 }],
      outcomes: [],
    };
    const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
    try {
      expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe(`${words}, изменено 1 сущность`);
    } finally { await page.close(); }
  }
});

test('a failed run states its failure, never that its agent found nothing', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...(emptyAgentRun([{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'failed', produced: 0 }]) as Record<string, unknown>),
    state: 'failed', phase: 'failed', publishedUnits: 0, records: 0,
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'failed', phase: 'failed', generation: 1, attempts: 1 }],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // The run did not finish, so its title says that; the group's own line says its phase, never that it searched.
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Запуск завершился ошибкой.');
    expect(page.container.querySelector('[data-testid="fill-run-group-status"]')?.textContent).toBe('Ошибка');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')).toBeNull();
    const text = page.container.textContent ?? '';
    expect(text).not.toContain('Ничего не создано');
    expect(text).not.toContain('не открыл ни одного файла');
  } finally { await page.close(); }
});

test('the run page shows why the confirmed run stopped before its first step', async () => {
  planAnswer = { plan: ALL_PLAN };
  runAnswer = {
    ...(emptyAgentRun([]) as Record<string, unknown>),
    state: 'failed', phase: 'failed', final: true, publishedUnits: 0, records: 0, groups: [], units: [],
    message: 'The confirmed fill plan can no longer run. Prepare a new plan. The selected producer disk has no enabled lock.',
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Запуск завершился ошибкой.');
    expect(page.container.querySelector('[data-testid="fill-run-final"]')?.textContent)
      .toContain('The selected producer disk has no enabled lock.');
    expect(page.container.querySelector('[data-testid="fill-run-retry"]')).not.toBeNull();
  } finally { await page.close(); }
});

test('a stopped run states that it was stopped, never that its agent found nothing', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...(emptyAgentRun([]) as Record<string, unknown>),
    state: 'cancelled', phase: 'stopped', publishedUnits: 0, records: 0,
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'cancelled', phase: 'cancelled' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'cancelled', phase: 'cancelled', generation: 1, attempts: 1 }],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Запуск остановлен.');
    expect(page.container.querySelector('[data-testid="fill-run-group-status"]')?.textContent).toBe('Отменено');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')).toBeNull();
    expect(page.container.textContent).not.toContain('Ничего не создано');
  } finally { await page.close(); }
});

test('a skipped group states its skip, never that its producer found nothing', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: 3,
    selected: ['demo.alpha', 'demo.beta'], order: ['demo.alpha', 'demo.beta'],
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'skipped', phase: 'skipped' },
    ],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'skipped', phase: 'skipped', skippedBecause: 'run ended', generation: 1, attempts: 1 },
    ],
    entities: [{ plugin: 'disk', kind: 'demo.alpha', created: 3, updated: 0 }], entityTotals: [{ kind: 'demo.alpha', created: 3, updated: 0 }], outcomes: [], agentExchanges: [EMPTY_EXCHANGE],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Файлы: создано 3');
    const lines = [...page.container.querySelectorAll('[data-testid="fill-run-group-result"]')].map((one) => one.textContent ?? '');
    expect(lines[0]).toBe('Файлы: создано 3');
    const statuses = [...page.container.querySelectorAll('[data-testid="fill-run-group-status"]')].map((one) => one.textContent ?? '');
    expect(statuses[1]).toBe('Пропущено');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')).toBeNull();
    expect(page.container.textContent).not.toContain('Ничего не создано');
  } finally { await page.close(); }
});

test('a group still waiting when its run ended states its wait, never that it found nothing', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 0, records: 0,
    selected: ['demo.beta'], order: ['agent-fill'],
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'waiting', phase: 'waiting' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'planned', phase: 'waiting', generation: 1, attempts: 0 }],
    entities: [], outcomes: [], agentExchanges: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // The run is over, so the group's line is settled, but the group never searched: it only states its own phase.
    expect(page.container.querySelector('[data-testid="fill-run-group-status"]')?.textContent).toBe('Ожидает');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')).toBeNull();
    expect(page.container.textContent).not.toContain('Ничего не создано');
  } finally { await page.close(); }
});

test('a group that changed nothing says so, never that its agent opened nothing', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = emptyAgentRun([{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'unchanged', produced: 0 }]);
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не изменено: всё уже было записано');
    expect(page.container.querySelector('[data-testid="fill-run-group-result"]')?.textContent).toContain('Ничего не изменено');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')).toBeNull();
    expect(page.container.textContent).not.toContain('не открыл ни одного файла');
  } finally { await page.close(); }
});

test('an agent group is named as an agent even before the plan is read', async () => {
  // The plan is read apart from the run and is absent here: the agent's own exchange names its producer.
  runAnswer = emptyAgentRun([]);
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не создано: агент не нашёл ни одной сущности');
    expect(page.container.querySelector('[data-testid="fill-run-group-result"]')?.textContent).toContain('агент не нашёл ни одной сущности');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')?.textContent).toBe('Агент не открыл ни одного файла и не сделал ни одного вызова инструментов.');
  } finally { await page.close(); }
});

test('a run that only changed entities starts its title with a capital', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 2, records: 3,
    selected: ['demo.alpha', 'demo.gamma'], order: ['demo.alpha', 'demo.gamma'],
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.gamma', group: 'docs', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
    ],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.gamma', stage: 'disk:demo.gamma', scope: 'scenario', status: 'published', phase: 'done', generation: 1, attempts: 1 },
    ],
    entities: [{ plugin: 'disk', kind: 'demo.alpha', created: 0, updated: 2 }, { plugin: 'disk', kind: 'demo.gamma', created: 0, updated: 1 }],
    entityTotals: [{ kind: 'demo.alpha', created: 0, updated: 2 }, { kind: 'demo.gamma', created: 0, updated: 1 }], outcomes: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Изменено 3 сущности');
  } finally { await page.close(); }
});

test('committed fact notices refresh a running counter once and leave a finished run alone', async () => {
  const previousSource = globalThis.EventSource;
  const sources: EventTarget[] = [];
  class FixtureEventSource extends EventTarget {
    constructor() { super(); sources.push(this); }
    close(): void {}
  }
  globalThis.EventSource = FixtureEventSource as unknown as typeof EventSource;
  runAnswer = { ...RUN, records: 0, publishedEntities: 0, publishedRelations: 0 };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const counter = () => page.container.querySelector('[data-testid="fill-run-records"]')?.textContent;
    const reads = () => requests.filter(request => request.path.endsWith('/api/fill-runs/fill-run-1')).length;
    const emit = (notice: object) => {
      sources[0]!.dispatchEvent(new MessageEvent('change', { data: JSON.stringify(notice) }));
    };
    expect(sources).toHaveLength(1);
    expect(counter()).toBe('Записано 0 сущностей и 0 связей');
    const before = reads();
    await act(async () => {
      emit({ revision: '1', fact: 'f1', run: 'r1' });
      runAnswer = { ...RUN, records: 18, publishedEntities: 1, publishedRelations: 17 };
      emit({ revision: '2', fact: 'f2' });
      emit({ revision: '3', fact: 'f3' });
    });
    await settle();
    expect(reads()).toBe(before + 1);
    expect(counter()).toBe('Записано 1 сущность и 17 связей');

    await act(async () => {
      await setWikiLanguage('en');
      runAnswer = { ...RUN, state: 'succeeded', phase: 'succeeded', final: true, records: 18, publishedEntities: 1, publishedRelations: 17 };
      emit({ revision: '4', run: 'r2' });
    });
    await settle();
    expect(counter()).toBe('Wrote 1 entity and 17 relations');
    const finished = reads();
    await act(async () => {
      emit({ revision: '5', fact: 'f4' });
      emit({ revision: '6', run: 'r3' });
    });
    await settle();
    expect(reads()).toBe(finished);
  } finally {
    await page.close();
    globalThis.EventSource = previousSource;
  }
});

test('a finalized run with an unsealed trace refreshes until the trace is sealed, then stops', async () => {
  runAnswer = { ...RUN, state: 'succeeded', phase: 'succeeded', final: true, traceSealed: false, summary: { wallMs: 100, steps: [] } };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const reads = () => requests.filter(request => request.path.endsWith('/api/fill-runs/fill-run-1')).length;
    const initial = reads();
    runAnswer = { ...RUN, state: 'succeeded', phase: 'succeeded', final: true, traceSealed: true, summary: { wallMs: 500, steps: [] } };
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    await settle();
    const afterSeal = reads();
    expect(afterSeal).toBeGreaterThan(initial);
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 450)); });
    await settle();
    expect(reads()).toBe(afterSeal);
  } finally {
    await page.close();
  }
});

test('prepare ignores fact and running run SSE notices and refreshes POST /api/fill-plans once on run completion or catalogue change', async () => {
  const previousSource = globalThis.EventSource;
  const sources: EventTarget[] = [];
  class FixtureEventSource extends EventTarget {
    constructor() { super(); sources.push(this); }
    close(): void {}
  }
  globalThis.EventSource = FixtureEventSource as unknown as typeof EventSource;
  const previousFillState = statusFillState;
  statusFillState = 'running';
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.alpha' });
  try {
    const planReads = () => requests.filter(request => request.method === 'POST' && request.path.endsWith('/api/fill-plans')).length;
    const emit = (notice: object) => {
      for (const source of sources) source.dispatchEvent(new MessageEvent('change', { data: JSON.stringify(notice) }));
    };
    const initial = planReads();
    expect(initial).toBeGreaterThan(0);
    await act(async () => {
      emit({ revision: '1', fact: 'f1', run: 'r1' });
      emit({ revision: '2', fact: 'f2' });
      emit({ revision: '3', run: 'r2' });
    });
    await settle();
    expect(planReads()).toBe(initial);

    // Run finishes -> status transitions from live to idle -> one POST /api/fill-plans refresh.
    statusFillState = 'idle';
    await act(async () => {
      emit({ revision: '4', run: 'r3' });
    });
    await settle();
    expect(planReads()).toBe(initial + 1);

    // Catalogue change -> one POST /api/fill-plans refresh.
    await act(async () => {
      emit({ revision: '5', catalogue: 'c1' });
    });
    await settle();
    expect(planReads()).toBe(initial + 2);
  } finally {
    statusFillState = previousFillState;
    await page.close();
    globalThis.EventSource = previousSource;
  }
});

test('the runs list states a run that wrote nothing as nothing created, never as a published unit', async () => {
  runAnswer = { ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, records: 0, publishedUnits: 1 };
  const page = await render([section('runs', 'runs', {})]);
  try {
    const summary = page.container.querySelector('[data-testid="runs-summary"]')?.textContent ?? '';
    expect(summary).toContain('Ничего не создано');
    expect(summary).not.toContain('единиц');
    expect(summary).not.toContain('Опубликовано');
  } finally { await page.close(); }
});

test('a finished partial run shows its final state, not a remaining time, and names its skipped units', async () => {
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 3, state: 'failed', phase: 'failed' }],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:b', status: 'failed', phase: 'failed', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:c', status: 'skipped', phase: 'skipped', skippedBecause: 'unit disk:demo.alpha generation 1 failed', generation: 1, attempts: 1,
        wait: { cause: 'failed-unit', unitId: 'disk:demo.alpha', generation: 1, completion: { unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0 } } },
    ],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-final"]')?.getAttribute('data-phase')).toBe('partial');
    expect(page.container.querySelector('[data-testid="fill-run-final-title"]')?.textContent).toContain('не полностью');
    expect(page.container.querySelector('[data-testid="fill-run-time"]')?.textContent).not.toContain('Осталось');
    expect(page.container.querySelector('[data-testid="fill-run-units"]')?.textContent).toContain('не удалось заполнить');
    expect(page.container.querySelector('[data-testid="fill-run-retry"]')).not.toBeNull();
  } finally { await page.close(); }
});

test('the run summary states the tokens a live fill spent: the reported and the estimated ones alike', async () => {
  // The run's answer as the product serves it while the fill is open: one turn answered with its own report, and one
  // still open, whose estimate the stream already charged (madarch-rcyu, review ALX-2032).
  runAnswer = {
    ...RUN,
    agentUsage: {
      lines: [
        { kind: 'demo.beta', field: '', model: 'fixture-model', plugin: 'agent-fill', inputTokens: 120, outputTokens: 20, cachedWriteTokens: 14, cachedReadTokens: 60, totalTokens: 214, cost: [], turns: 1, stopped: null },
        { kind: 'demo.gamma', field: '', model: 'fixture-model', plugin: 'agent-fill', inputTokens: 100, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 100, cost: [], turns: 0, stopped: null },
      ],
      inputTokens: 220, outputTokens: 20, cachedWriteTokens: 14, cachedReadTokens: 60, totalTokens: 314, cost: [], turns: 1, stops: [], accuracy: 'estimated', incomplete: true,
    },
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const tokens = page.container.querySelector('[data-testid="fill-run-tokens"]');
    // The header states the run's own total, apart from the categories; the spend of a run still under way wears its
    // estimate rather than the zero the owner read.
    expect(tokens?.getAttribute('data-state')).toBe('filled');
    expect(tokens?.querySelector('[data-part="total"]')?.textContent).toBe('314');
    // Every category stands beside its own number, in the legend's fixed order: a swap of two values fails here.
    expect(legendPairs(tokens)).toEqual(['Вход=220', 'Выход=20', 'Запись кэша=14', 'Чтение кэша=60']);
    expect(tokens?.textContent).toContain('оценка');
    expect(tokens?.textContent).toContain('часть ходов без данных');
    expect(page.container.querySelector('[data-testid="fill-run-page"]')?.getAttribute('data-state')).toBe('running');
  } finally { await page.close(); }
});

test.each([
  { language: 'ru', sentence: 'Достигнут лимит токенов запуска', numbers: '1 249 431 из 300 000', next: 'Поднимите предел токенов запуска' },
  { language: 'en', sentence: 'Run token limit reached', numbers: '1,249,431 of 300,000', next: "Raise the run's token cap" },
] as const)('the $language run card explains a token cap stop with the total spent and the cap', async ({ language, sentence, numbers, next }) => {
  await setWikiLanguage(language);
  runAnswer = {
    ...RUN,
    state: 'completed_partial',
    phase: 'partial',
    final: true,
    tokenCap: 300_000,
    agentUsage: {
      inputTokens: 18_631, outputTokens: 11_921, cachedWriteTokens: 0, cachedReadTokens: 1_218_879,
      totalTokens: 1_249_431, accuracy: 'reported', incomplete: false,
      stops: [{ kind: 'demo.beta', field: '', model: 'fixture-model', scope: 'run', bound: 'tokens' }],
    },
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' }, NAVIGATION, { language });
  try {
    const stop = page.container.querySelector('[data-testid="fill-run-stop"]')?.textContent?.replace(/\s/gu, ' ');
    expect(stop).toContain(sentence);
    expect(stop).toContain(numbers);
    // The cap is the cause to change, so the next step names the cap rather than a blind retry (ALX-3528, minor 1).
    expect(page.container.textContent).toContain(next);
    // An end a person can act on offers the same retry a stopped run offers (ALX-3528, minor 3).
    expect(page.container.querySelector('[data-testid="fill-run-retry"]')).not.toBeNull();
  } finally { await page.close(); }
});

test('the run summary says when no turn reported tokens', async () => {
  runAnswer = {
    ...RUN,
    agentUsage: { inputTokens: 0, outputTokens: 0, cachedWriteTokens: 0, cachedReadTokens: 0, totalTokens: 0, accuracy: 'unknown', incomplete: false },
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // A run whose turns stated nothing says it once, and draws no empty bar to read.
    expect(page.container.querySelector('[data-testid="fill-run-tokens"]')?.getAttribute('data-state')).toBe('unknown');
    expect(page.container.querySelector('[data-testid="fill-run-tokens"]')?.textContent).toBe('Токены: не сообщены');
  } finally { await page.close(); }
});

beforeEach(async () => {
  requests.length = 0;
  fillSelectionFailure = null;
  planFailure = false;
  planGeneration = 1;
  planMovedOnStart = false;
  runAnswer = RUN;
  planAnswer = null;
  savedAgent = null;
  productSettings = { pauseAfterTokens: 200_000 };
  readerSettings = { role: 'everything', asked: true, roles: ['everything'], pluginsUnconfined: null, pluginIsolation: { capable: true, reason: 'plugins run isolated on this machine' } };
  holdSettings = null;
  holdChoices = null;
  holdStart = null;
  agentOffers = [
    { id: 'claude-code', label: 'Claude Code', installed: true, auth: 'configured', authSource: '/home/person/.claude/.credentials.json', authDetail: '', where: '/opt/claude', version: '1.0', install: null },
    { id: 'codex', label: 'Codex', installed: true, auth: 'configured', authSource: '/home/person/.codex/auth.json', authDetail: '', where: '/opt/codex', version: '2.0', install: null },
    { id: 'omp', label: 'omp', installed: false, auth: 'unknown', authSource: 'none', authDetail: '', where: null, version: null, install: null },
  ];
  await setWikiLanguage('ru');
  (globalThis as { fetch: typeof fetch }).fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined;
    const { events: _events, units, records, ...runHeader } = runAnswer as typeof RUN;
    const summary = {
      ...runHeader, totalUnits: units.length, recordCount: records,
      failedUnits: units.filter(unit => unit.phase === 'failed').length,
    };
    requests.push({ path: url.pathname + url.search, method, body });
    // The state the catalogue reads comes through the one read API (madarch-64o5.136 restore).
    if (url.pathname.endsWith('/graphql')) {
      const operation = typeof (body as { query?: unknown } | undefined)?.query === 'string' ? (body as { query: string }).query : '';
      if (operation.includes('fillStepChanges')) {
        const variables = (body as { variables?: Record<string, unknown> }).variables;
        if (variables?.run !== 'fill-run-1' || variables.step !== 'past' || variables.cursor !== 'next-past') {
          return answer(url.pathname, { errors: [{ message: 'Wrong change page' }] });
        }
        return answer(url.pathname, { data: { fillStepChanges: { items: [{
          type: 'retired',
          change: { kind: 'demo.alpha', vertexUid: 'another/past', journal: { runId: 'fill-run-1', unitId: 'old', generation: 1, operationUid: 'op', assertionUid: 'next-assertion' } },
        }], nextCursor: null } } });
      }
      if (operation.includes('fillRuns')) return answer(url.pathname, { data: { fillRuns: [summary] } });
      if (operation.includes('fillStatus')) return answer(url.pathname, { data: { fillStatus: { fill: { state: 'idle' }, filled: true, incomplete: false, manifest: 'ok' } } });
      if (operation.includes('fillPlan')) {
        if (planFailure) return Response.json({ errors: [{ message: 'The operation could not be completed.' }] }, { status: 200 });
        const variables = (body as { variables?: { selected?: string[]; pluginsOnly?: boolean } }).variables;
        const planned = (planAnswer ?? planFor({ selected: variables?.selected, pluginsOnly: variables?.pluginsOnly === true })) as { plan: unknown };
        return answer(url.pathname, { data: { fillPlan: planned.plan } });
      }
      if (operation.includes('products')) return answer(url.pathname, { data: { products: { current: 'portal', products: [] } } });
      return answer(url.pathname, { data: {} });
    }
    if (url.pathname.endsWith('/api/graph/search') && url.searchParams.get('query') === 'unavailable') {
      return Response.json({ message: 'Search is temporarily unavailable' }, { status: 500 });
    }
    if (url.pathname.endsWith('/api/fill-plans')) {
      if (planFailure) return Response.json({ error: { code: 'INTERNAL', message: 'The operation could not be completed.' } }, { status: 500 });
      return answer(url.pathname, planAnswer ?? planFor(body as PlanRequest | undefined));
    }
    if (url.pathname.endsWith('/api/agents')) return answer(url.pathname, { agents: agentOffers, chosen: savedAgent });
    if (url.pathname.endsWith('/api/agent-choices')) {
      const asked = url.searchParams.get('agent') ?? 'claude-code';
      const offered = asked === 'codex'
        ? { choices: { model: { name: 'Model', current: 'gpt-5-codex', values: [{ value: 'gpt-5-codex', name: 'GPT-5 Codex' }, { value: 'gpt-5-mini', name: 'GPT-5 mini' }] }, reasoning: { name: 'Reasoning', current: 'high', values: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] } } }
        : { choices: { model: { name: 'Model', current: 'opus', values: [{ value: 'opus', name: 'Opus' }, { value: 'sonnet', name: 'Sonnet' }] }, reasoning: { name: 'Reasoning', current: 'medium', values: [{ value: 'low', name: 'Low' }, { value: 'medium', name: 'Medium' }] } } };
      const offeredAgent = { id: asked, label: asked === 'codex' ? 'Codex' : 'Claude Code' };
      if (holdChoices !== null) return await new Promise<Response>((resolve) => { holdChoices = () => resolve(answer(url.pathname, { agent: offeredAgent, ...offered })); });
      return answer(url.pathname, { agent: offeredAgent, ...offered });
    }
    if (url.pathname.endsWith('/api/status')) return answer(url.pathname, { fill: { state: statusFillState, ...(statusFillState === 'idle' ? {} : { runId: 'fill-run-1' }) }, product: { id: 'p1', name: 'Portal' }, repositories: [{ name: 'app', filled: true }] });
    if (url.pathname.endsWith('/api/pairing-requests')) return answer(url.pathname, { data: [] });
    if (url.pathname.endsWith('/api/settings')) {
      if (method === 'POST') {
        const asked = body as { pluginsUnconfined?: boolean } | null;
        if (asked?.pluginsUnconfined !== undefined) readerSettings = { ...readerSettings, pluginsUnconfined: asked.pluginsUnconfined };
      }
      return answer(url.pathname, readerSettings);
    }
    if (url.pathname.endsWith('/api/product-settings')) {
      if (holdSettings !== null) return await new Promise<Response>((resolve) => { holdSettings = () => resolve(answer(url.pathname, productSettings)); });
      return answer(url.pathname, productSettings);
    }
    if (url.pathname.endsWith('/api/fill-runs/fill-run-1')) return answer(url.pathname, { run: runAnswer });
    if (method === 'GET' && url.pathname.endsWith('/api/fill-runs')) return answer(url.pathname, { runs: [summary] });
    if (url.pathname.endsWith('/api/fill-runs')) {
      const pressed = (body ?? {}) as PlanRequest;
      const start = (): Response => {
        // The plan a press confirms is the plan the routes prepare for that very press (ALX-4105): a digest prepared for
        // another body is refused, and a plan that moved between the preview and the press is refused once.
        const prepared = ((planAnswer ?? planFor(pressed)) as { plan: { planDigest?: string } }).plan.planDigest;
        if (planMovedOnStart || pressed.planDigest !== prepared) {
          planMovedOnStart = false;
          planGeneration += 1;
          return new Response(JSON.stringify({ error: { code: 'FILL_PLAN_CHANGED', message: 'The selection, inputs or executor changed.' } }), { status: 409, headers: { 'content-type': 'application/json' } });
        }
        return fillSelectionFailure === null
          ? answer(url.pathname, { runId: 'fill-run-2', order: ['demo.gamma'] })
          : new Response(JSON.stringify(fillSelectionFailure.body), { status: fillSelectionFailure.status, headers: { 'content-type': 'application/json' } });
      };
      if (holdStart !== null) return await new Promise<Response>((resolve) => { holdStart = () => resolve(start()); });
      return start();
    }
    if (url.pathname.endsWith('/pause') || url.pathname.endsWith('/stop')) return answer(url.pathname, {});
    return answer(url.pathname, {});
  }) as unknown as typeof fetch;
});

async function settle(): Promise<void> {
  for (let at = 0; at < 12; at += 1) await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
}

/** Waits out the panel's pause before it prepares a plan again after a bound changed (ALX-4105). */
async function settlePress(): Promise<void> {
  await settle();
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 320)); });
  await settle();
}

type PageRuntime = Parameters<typeof PageView>[0]['runtime'];

async function render(sections: Section[], variables: Record<string, unknown> = {}, navigation = NAVIGATION, overrides: Partial<PageRuntime> & { routeParams?: Readonly<Record<string, string>> } = {}): Promise<{ container: HTMLElement; opened: string[]; close: () => Promise<void> }> {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const opened: string[] = [];
  const { routeParams, ...runtimeOverrides } = overrides;
  // A catalogue section reads its own index, as the page's request answers it (ALX-3059).
  const data: Record<string, unknown> = {};
  for (const one of sections) if (one.component === 'catalogue') data[one.id] = indexOf(navigation);
  await act(async () => {
    root.render(createElement(TooltipProvider, null, createElement(PageView, {
      composition: { template: 'fill', operation: '', variables, sections, findings: [], ...(routeParams === undefined ? {} : { routeParams }) },
      data,
      runtime: {
        base: '', language: 'ru', busy: false, variables, product: 'Portal', navigation, pageName: null,
        open: (path: string) => { opened.push(path); }, reload: () => undefined, role: 'everything',
        // The frame reads this machine's plugin isolation once (`/api/settings`); a page reads it from the runtime.
        machine: {
          pluginIsolation: (readerSettings['pluginIsolation'] as { capable: boolean; reason: string } | undefined) ?? null,
          pluginsUnconfined: (readerSettings['pluginsUnconfined'] as boolean | null | undefined) ?? null,
          reload: () => undefined,
        },
        ...runtimeOverrides,
      },
    })));
  });
  await settle();
  return { container, opened, close: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

function buttonReason(button: Element | null): string | null | undefined {
  return document.getElementById(button?.getAttribute('aria-describedby') ?? '')?.textContent;
}

/** One choice of a kit menu: its trigger is pressed and its item is chosen. */
async function choose(container: HTMLElement, menu: string, value: string): Promise<void> {
  const trigger = container.querySelector(`[data-testid="${menu}"]`) as HTMLElement | null;
  expect(trigger).not.toBeNull();
  await act(async () => {
    trigger!.dispatchEvent(new window.PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    trigger!.click();
  });
  await settle();
  const item = document.querySelector(`[data-testid="${menu}-${value}"]`) as HTMLElement | null;
  expect(item).not.toBeNull();
  await act(async () => { item!.click(); });
  await settle();
}

/** The catalogue's areas stand in its master list (ALX-3088): a press picks one and opens its own kinds. */
async function pickArea(container: HTMLElement, area: string): Promise<void> {
  const row = container.querySelector(`[data-testid="master-detail-row"][data-group="${area}"]`) as HTMLButtonElement | null;
  expect(row).not.toBeNull();
  await act(async () => { row!.click(); });
  await settle();
}

/** The kinds the page mounted: «Все области» mounts none until a search finds one or the reader opens an area. */
const kindRows = (container: HTMLElement): NodeListOf<Element> => container.querySelectorAll('[data-testid="catalogue-kind"]');

/** A native value set, so React's value tracker sees the typed text. */

/** The checked state of the kit's Radix Checkbox, as the button itself states it. */
function checkedOf(element: Element | null): boolean {
  return element?.getAttribute('data-state') === 'checked';
}

/** A bound typed into the panel's own field (ALX-3946), the way a person's typing sets it. */
async function setBound(container: HTMLElement, testId: string, value: string): Promise<void> {
  const input = container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`);
  expect(input).not.toBeNull();
  await act(async () => { type(input!, value); });
  await settle();
}

function type(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value') ?? Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value');
  const setter = descriptor?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}

test('the catalogue shows recorded applicability, its reason and ancestor without confusing zero with absence', async () => {
  const absent = { kind: 'demo.beta', state: 'inapplicable', reason: 'В репозитории нет словаря', ancestor: 'demo.alpha', evidence: ['assertion-1'], contested: true };
  planAnswer = { plan: { ...ALL_PLAN, kinds: [{ ...ALPHA, applicability: { ...absent, kind: 'demo.alpha', state: 'unknown', ancestor: undefined, contested: false, reason: 'Поиск не завершён' } }, { ...BETA, applicability: absent }, { ...GAMMA, applicability: { ...absent, kind: 'demo.gamma', state: 'empty', ancestor: undefined, contested: false, reason: 'Поиск завершён без результатов' } }] } };
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    // A kind's fill stands behind the row's own press, and its area is what the page shows of it.
    const held = (kind: string): Element | null => page.container.querySelector(`[data-details-for="${kind}"]`);
    await pickArea(page.container, 'demo.code');
    expect(held('demo.alpha')?.querySelector('[data-testid="catalogue-applicability-state"]')?.textContent).toBe('Неизвестно');
    await pickArea(page.container, 'demo.docs');
    const beta = held('demo.beta');
    expect(beta?.querySelector('[data-testid="catalogue-applicability-state"]')?.textContent).toBe('Неприменимо');
    expect(beta?.querySelector('[data-testid="catalogue-applicability-reason"]')?.textContent).toBe('Причина: В репозитории нет словаря');
    expect(beta?.querySelector('[data-testid="catalogue-applicability-ancestor"]')?.textContent).toBe('Унаследовано от: Файлы');
    expect(beta?.textContent).toContain('Есть разногласия');
    expect(held('demo.gamma')?.querySelector('[data-testid="catalogue-applicability-state"]')?.textContent).toBe('Ничего не найдено');
  } finally { await page.close(); }
});

test('the preparation plan lists an inapplicable skip with the recorded reason and ancestor', async () => {
  const applicability = { kind: 'demo.beta', state: 'inapplicable', reason: 'В репозитории нет словаря', ancestor: 'demo.alpha', evidence: ['assertion-1'], contested: false };
  planAnswer = { plan: { ...ALL_PLAN, order: [], units: [], needsAgent: [], skipped: [{ kind: 'demo.beta', fields: ['definition'], reason: applicability.reason, applicability }] } };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.beta' });
  try {
    const skipped = page.container.querySelector('[data-testid="prepare-skipped"]');
    expect(skipped?.textContent).toContain('Термины');
    expect(skipped?.textContent).toContain('Неприменимо');
    expect(skipped?.textContent).toContain('Причина: В репозитории нет словаря');
    expect(skipped?.textContent).toContain('Унаследовано от: Файлы');
    expect(page.container.querySelector('[data-testid="prepare-run"]')?.hasAttribute('disabled')).toBe(true);
    expect(buttonReason(page.container.querySelector('[data-testid="prepare-run"]'))).toContain('Запускать нечего');
  } finally { await page.close(); }
});

test('preparation sends the selected agent for a conditional skip from the server plan', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  const applicability = { kind: 'demo.beta', state: 'inapplicable', reason: 'No glossary marker found', ancestor: 'demo.profile', evidence: ['assertion-1'], contested: false };
  planAnswer = { plan: { ...ALL_PLAN, requestedKinds: ['demo.alpha', 'demo.beta'], selectedKinds: ['demo.alpha', 'demo.beta'], units: [{ plugin: 'disk', kind: 'demo.alpha' }, { plugin: 'agent-fill', kind: 'demo.beta' }], kinds: [ALPHA, { ...BETA, applicability }], needsAgent: [{ kind: 'demo.beta', fields: BETA.agentFields }], skipped: [{ kind: 'demo.beta', fields: BETA.agentFields, reason: applicability.reason, applicability, conditional: true }] } };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.alpha,demo.beta' });
  try {
    expect(page.container.querySelector('[data-testid="prepare-skipped"]')).toBeNull();
    const button = page.container.querySelector<HTMLButtonElement>('[data-testid="prepare-run"]')!;
    expect(button.disabled).toBe(false);
    await act(async () => { button.click(); });
    await settle();
    const pressed = requests.find(one => one.method === 'POST' && one.path.endsWith('/api/fill-runs'));
    expect(pressed?.body).toMatchObject({ selected: ['demo.alpha', 'demo.beta'], agent: 'claude-code', pluginsOnly: false });
  } finally { await page.close(); }
});

test('the catalogue reads by default, in the catalogue\'s words, with counts, «в продукте» and the plan\'s producers', async () => {
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    // «Все области» names the areas and mounts no row; a press on one opens its kinds as dense rows.
    const text = page.container.textContent ?? '';
    expect(text).toContain('Код');
    expect(text).toContain('Документы');
    await pickArea(page.container, 'demo.code');
    expect(page.container.textContent).toContain('Файл кода');
    expect(page.container.querySelector('[data-testid="catalogue-count"]')?.textContent).toBe('2');
    expect(page.container.textContent).toContain('В продукте');
    expect(page.container.textContent).toContain('Заполнит: disk');
    await pickArea(page.container, 'demo.docs');
    expect(page.container.textContent).toContain('Термины');
    expect(page.container.textContent).toContain('Заполнит агент: Определение');
    expect(page.container.querySelector('[data-testid="catalogue-select"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="catalogue-kind-check-demo.gamma"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="catalogue-clear-selection"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="catalogue-select-all"]')).toBeNull();
    // Search reads the definition too, and opens the areas that hold a match.
    const search = page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement;
    await act(async () => { type(search, 'Термин продукта'); });
    expect(page.container.textContent).toContain('Термины');
    expect(page.container.textContent).not.toContain('Сценарии');
  } finally {
    await page.close();
  }
});

test('the catalogue lists every declared kind, searches all of them and keeps «в продукте» apart from the fill selection', async () => {
  const navigation = { ...NAVIGATION, kinds: [
    { ...NAVIGATION.kinds[0]!, kind: 'demo.alpha', taken: true, count: 2, entryId: 'e1' },
    { ...NAVIGATION.kinds[1]!, kind: 'demo.beta', taken: false, count: 0, entryId: 'e2' },
    { ...NAVIGATION.kinds[2]!, kind: 'demo.gamma', taken: true, count: 3, entryId: 'e3' },
    { ...NAVIGATION.kinds[1]!, kind: 'demo.delta', one: 'Схема', many: 'Схемы', definition: 'Описание схемы', group: 'demo.code', taken: false, count: 0, entryId: 'e4' },
  ] };
  window.history.replaceState({}, '', '/p/catalogue');
  const page = await render([section('catalogue', 'catalogue', {})], {}, navigation);
  try {
    // Every declared kind is counted with the numbers the index gives — four kinds, five records — though «Все области»
    // mounts none of them until a search or an area opens them (ALX-3088).
    expect(kindRows(page.container)).toHaveLength(0);
    expect(page.container.querySelector('[data-testid="catalogue-total"]')?.textContent).toBe('Показано 4 из 4 видов · 5 записей');
    // Search reads every kind, the available ones included, by their words and their definition.
    const search = page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement;
    await act(async () => { type(search, 'Схемы'); });
    expect(kindRows(page.container)).toHaveLength(1);
    // A kind available to connect says so, opens no page and describes no fill: it stands as one row, with nothing to open.
    const delta = page.container.querySelector('[data-kind="demo.delta"]')!;
    expect(delta.querySelector('[data-testid="catalogue-available"]')?.textContent).toBe('Доступен к подключению');
    expect(delta.querySelector('a')).toBeNull();
    expect(page.container.querySelector('[data-details-for="demo.delta"]')).toBeNull();
    await act(async () => { type(search, 'Описание схемы'); });
    expect(page.container.querySelector('[data-kind="demo.delta"]')).not.toBeNull();
    await act(async () => { type(search, ''); });
    // «В продукте» is the connected kinds alone, at either answer, and the counters state the matches.
    await choose(page.container, 'catalogue-taken-filter', 'in');
    expect(page.container.querySelector('[data-testid="catalogue-total"]')?.textContent).toContain('Показано 2 из 4 видов');
    await pickArea(page.container, 'demo.docs');
    expect(kindRows(page.container)).toHaveLength(1);
    await choose(page.container, 'catalogue-taken-filter', 'out');
    await pickArea(page.container, 'demo.code');
    expect(kindRows(page.container)).toHaveLength(1);
    expect(page.container.querySelector('[data-kind="demo.delta"]')).not.toBeNull();
    // In selection mode a kind available to connect carries no checkbox, and «Выбрать всё» under the «не в продукте»
    // filter chooses nothing: the filter and the selection are separate.
    await act(async () => { (page.container.querySelector('[data-testid="catalogue-select"]') as HTMLButtonElement).click(); });
    await settle();
    expect(page.container.querySelector('[data-testid="catalogue-kind-check-demo.delta"]')).toBeNull();
    await act(async () => { (page.container.querySelector('[data-testid="catalogue-select-all"]') as HTMLButtonElement).click(); });
    expect(new URLSearchParams(window.location.search).has('kinds')).toBe(false);
    expect(page.container.querySelector('[data-testid="catalogue-selected-count"]')?.textContent).toContain('Не выбрано ни одного вида');
    // The same page with «в продукте: любое» offers a checkbox on the connected kinds only.
    await choose(page.container, 'catalogue-taken-filter', 'any');
    expect(page.container.querySelector('[data-testid="catalogue-kind-check-demo.delta"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="catalogue-kind-check-demo.alpha"]')).not.toBeNull();
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('the preparation page localizes an internal fill plan failure', async () => {
  planFailure = true;
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.beta' });
  try {
    expect(page.container.querySelector('[data-testid="prepare-error"]')?.textContent).toBe('Не удалось выполнить операцию.');
  } finally {
    await page.close();
  }
});

test('a fill plan that fails leaves the catalogue and its ordinary filters working', async () => {
  planFailure = true;
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    // The kinds stand without the plan, and the ordinary filters keep filtering.
    expect(page.container.querySelector('[data-testid="catalogue-total"]')?.textContent).toContain('Показано 3 из 3 видов');
    const search = page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement;
    await act(async () => { type(search, 'Файл'); });
    expect(kindRows(page.container)).toHaveLength(1);
    await act(async () => { type(search, ''); });
    // The fill filter says its data is unavailable rather than emptying the catalogue.
    await choose(page.container, 'catalogue-fill-filter', 'plugins');
    expect(page.container.querySelector('[data-testid="catalogue-total"]')?.textContent).toContain('Показано 3 из 3 видов');
    await pickArea(page.container, 'demo.docs');
    expect(kindRows(page.container)).toHaveLength(2);
    expect(page.container.querySelector('[data-testid="catalogue-fill-unavailable"]')?.textContent).toContain('недоступны');
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('the catalogue and kinds list show the declared group facet', async () => {
  const navigation = {
    ...NAVIGATION,
    groups: [{ ...NAVIGATION.groups[0]!, name: 'architecture' }],
    kinds: [{ ...NAVIGATION.kinds[0]!, group: 'architecture' }],
  };
  const page = await render([section('catalogue', 'catalogue', {}), section('kinds', 'kinds', {})], {}, navigation);
  try {
    await pickArea(page.container, 'architecture');
    for (const testId of ['catalogue-kind-facet', 'kind-facet']) {
      const badge = page.container.querySelector(`[data-testid="${testId}"]`);
      expect(badge?.textContent).toBe('Архитектура');
      expect(badge?.classList.contains('text-[var(--facet-arch)]')).toBe(true);
    }
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('a failed search results request is announced as a problem', async () => {
  const page = await render([section('search', 'search', { results: true })], {}, NAVIGATION, {
    routeParams: { text: 'unavailable' },
  });
  try {
    const alert = page.container.querySelector('[data-testid="search-failure"]');
    expect(alert?.getAttribute('role')).toBe('alert');
    expect(alert?.textContent).toBe('Search is temporarily unavailable');
  } finally { await page.close(); }
});

test('the catalogue states the kinds and records it shows, the share of each area, and the fill state of every kind', async () => {
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    // Three kinds and five records stand here (madarch-64o5.133), and the list at the left states each area's own share
    // of them: «Все области» first, then the areas, in the manifest's order (ALX-3088).
    expect(page.container.querySelector('[data-testid="catalogue-total"]')?.textContent).toBe('Показано 3 из 3 видов · 5 записей');
    const counts = [...page.container.querySelectorAll('[data-testid="master-detail-count"]')].map((one) => one.textContent);
    expect(counts).toEqual(['3', '1', '2']);
    // A kind's badge is the graph's own count and the run's own verdict: two records is filled, none is never filled.
    const state = (kind: string): { value: string | null; text: string } => {
      const badge = page.container.querySelector(`[data-kind="${kind}"] [data-testid="catalogue-state"]`);
      return { value: badge?.getAttribute('data-state') ?? null, text: badge?.textContent ?? '' };
    };
    await pickArea(page.container, 'demo.code');
    expect(state('demo.alpha')).toEqual({ value: 'filled', text: 'Заполнено' });
    await pickArea(page.container, 'demo.docs');
    expect(state('demo.beta')).toEqual({ value: 'never', text: 'Не заполнено' });
    expect(state('demo.gamma')).toEqual({ value: 'filled', text: 'Заполнено' });
  } finally {
    await page.close();
  }
});


test('a kind the newest fill left failed wears that state, and the others keep the count of the graph', async () => {
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(),
    groups: [{ kind: 'demo.gamma', group: 'docs', plugin: 'disk', done: 0, total: 2, state: 'failed', phase: 'failed' }],
    units: [],
  };
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    await pickArea(page.container, 'demo.docs');
    expect(page.container.querySelector('[data-kind="demo.gamma"] [data-testid="catalogue-state"]')?.getAttribute('data-state')).toBe('failed');
    expect(page.container.querySelector('[data-kind="demo.gamma"] [data-testid="catalogue-state"]')?.textContent).toBe('Ошибка');
    await pickArea(page.container, 'demo.code');
    expect(page.container.querySelector('[data-kind="demo.alpha"] [data-testid="catalogue-state"]')?.getAttribute('data-state')).toBe('filled');
  } finally {
    await page.close();
  }
});

test('the catalogue stands without a right-hand contents list, and its areas are the way down the page', async () => {
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    // A hundred and thirty stops for the areas and the subgroups are no way through five hundred kinds: the list of areas
    // in the master-detail layout is (ALX-3088).
    expect(page.container.querySelector('[data-testid="catalogue-contents"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="catalogue-compact-contents"]')).toBeNull();
    const rows = [...page.container.querySelectorAll('[data-testid="master-detail-row"]')];
    expect(rows.map((one) => one.getAttribute('data-group'))).toEqual(['', 'demo.code', 'demo.docs']);
    // The chosen area is the one the page shows, and its press states that to assistive technology.
    await pickArea(page.container, 'demo.docs');
    expect(page.container.querySelector('[data-testid="master-detail-row"][data-group="demo.docs"]')?.getAttribute('aria-current')).toBe('true');
    expect(page.container.querySelector('[data-testid="catalogue-area-page"]')?.getAttribute('data-group')).toBe('demo.docs');
  } finally {
    await page.close();
  }
});

test('the catalogue page states one heading, walks to the product and keeps its choice on the heading\'s line', async () => {
  window.history.replaceState({}, '', '/p/catalogue');
  const header = { ...section('header', 'header', { productCrumb: true }), title: { en: 'Entity catalogue', ru: 'Каталог сущностей' } } as Section;
  const page = await render([header, section('catalogue', 'catalogue', {})], {}, NAVIGATION, { pageName: 'Каталог сущностей' });
  try {
    // One heading, the template's own words, never the product's name (the previous header read the home entity's label).
    const headings = page.container.querySelectorAll('h1');
    expect(headings).toHaveLength(1);
    expect(headings[0]?.textContent).toBe('Каталог сущностей');
    // The trail starts at the product's own page and ends at this one.
    const trail = page.container.querySelector('[data-testid="trail"]');
    expect(trail?.textContent).toBe('Portal/Каталог сущностей');
    expect(trail?.querySelector('a')?.getAttribute('href')).toBe('/');
    // The way into the choice stands at the end of the heading's line.
    const action = page.container.querySelector('[data-testid="page-header"] [data-testid="page-action"] [data-testid="catalogue-select"]');
    expect(action?.textContent).toBe('Выбрать для заполнения');
    expect(page.container.querySelector('[data-testid="master-detail-filters"] [data-testid="catalogue-select"]')).toBeNull();
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('the catalogue keeps its filter slice in the address, and a Back returns to the same filters', async () => {
  window.history.replaceState({}, '', '/p/catalogue?select=1&kinds=demo.alpha');
  const page = await render([section('catalogue', 'catalogue', {})], { select: '1', kinds: 'demo.alpha' });
  const query = (): URLSearchParams => new URLSearchParams(window.location.search);
  try {
    const search = page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement;
    await act(async () => { type(search, 'Схема'); });
    await choose(page.container, 'catalogue-taken-filter', 'any');
    const records = page.container.querySelector('[data-testid="catalogue-records-toggle"]') as HTMLButtonElement;
    await act(async () => { records.click(); });
    await settle();
    expect(query().get('q')).toBe('Схема');
    expect(query().get('records')).toBe('1');
    // The filters and the choice stand in one address: a press on a filter never drops the kinds.
    expect(query().get('select')).toBe('1');
    expect(query().get('kinds')).toBe('demo.alpha');
    // «Сбросить» clears the slice and keeps the choice the reader made.
    await act(async () => { (page.container.querySelector('[data-testid="catalogue-reset"]') as HTMLButtonElement).click(); });
    await settle();
    expect(query().get('q')).toBeNull();
    expect(query().get('records')).toBeNull();
    expect(query().get('select')).toBe('1');
    expect(query().get('kinds')).toBe('demo.alpha');
    // A filter's press, a reload and a Back open the page again on the same filters.
    await act(async () => { type(search, 'Термин'); });
    await choose(page.container, 'catalogue-taken-filter', 'out');
    await page.close();
    const again = await render([section('catalogue', 'catalogue', {})], { select: '1', kinds: 'demo.alpha' });
    try {
      expect((again.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value).toBe('Термин');
      expect(again.container.querySelector('[data-testid="catalogue-taken-filter"]')?.textContent).toContain('Не в продукте');
    } finally {
      await again.close();
    }
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('the areas and the kind rows walk with the arrow keys', async () => {
  window.history.replaceState({}, '', '/p/catalogue');
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    const rows = [...page.container.querySelectorAll<HTMLElement>('[data-testid="master-detail-row"]')];
    rows[1]?.focus();
    const list = page.container.querySelector('[data-testid="master-detail-groups"]')!;
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(rows[2]!);
    await act(async () => {
      list.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(document.activeElement).toBe(rows[rows.length - 1]!);
    // The rows of a chosen area are one list too: the arrow keys walk them without reaching for the mouse.
    await pickArea(page.container, 'demo.docs');
    const kinds = [...page.container.querySelectorAll<HTMLElement>('[data-testid="catalogue-kind"]')];
    expect(kinds.length).toBeGreaterThan(1);
    kinds[0]?.focus();
    const table = page.container.querySelector('[data-testid="catalogue-kinds"]')!;
    await act(async () => {
      table.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(kinds[1]!);
  } finally {
    await page.close();
  }
});

test('a kind with nothing to open draws one row, and what needs it stands on that row', async () => {
  window.history.replaceState({}, '', '/p/catalogue?select=1&kinds=demo.gamma');
  planAnswer = planFor({ selected: ['demo.gamma'] });
  const page = await render([section('catalogue', 'catalogue', {})], { select: '1', kinds: 'demo.gamma' });
  try {
    await pickArea(page.container, 'demo.code');
    // The prerequisite the server added says why on the row itself: a reader sees the reason without opening anything.
    const alpha = page.container.querySelector('[data-kind="demo.alpha"]')!;
    const needed = alpha.querySelector('[data-testid="catalogue-needed"]');
    expect(needed?.textContent).toBe('Нужно для Сценарии');
    expect(needed?.id).toBe(page.container.querySelector('[data-testid="catalogue-kind-check-demo.alpha"]')?.getAttribute('aria-describedby') ?? '');
    // The details speak of the fill; the dependency is the row's own line, never a second copy under it (ALX-3097).
    expect(page.container.querySelector('[data-details-for="demo.alpha"] [data-testid="catalogue-needed"]')).toBeNull();
    // A kind available to connect has no applicability and no fill: no press opens an empty box under its row.
    await pickArea(page.container, 'demo.docs');
    expect(page.container.querySelector('[data-kind="demo.beta"]')).not.toBeNull();
    expect(page.container.querySelector('[data-details-for="demo.beta"]')).toBeNull();
    expect(page.container.querySelector('[data-details-for="demo.gamma"]')).not.toBeNull();
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('an arrow from a details press walks to the next row, and Enter opens the focused row', async () => {
  window.history.replaceState({}, '', '/p/catalogue');
  planAnswer = planFor({ selected: ['demo.alpha', 'demo.beta', 'demo.gamma'] });
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    await pickArea(page.container, 'demo.docs');
    const rows = [...page.container.querySelectorAll<HTMLElement>('[data-testid="catalogue-kind"]')];
    expect(rows).toHaveLength(2);
    // The table keeps one tab stop, so a row without a link of its own is reachable all the same.
    expect(rows.filter((row) => row.getAttribute('tabindex') === '0')).toHaveLength(1);
    const press = page.container.querySelector('[data-details-for="demo.beta"] summary') as HTMLElement;
    press.focus();
    const table = page.container.querySelector('[data-testid="catalogue-kinds"]')!;
    await act(async () => { table.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })); });
    // An arrow from the row's own details walks to the neighbouring row, never back to the table's first (ALX-3097).
    expect(document.activeElement).toBe(rows[1]!);
    // The focused row answers Enter, opening the kind whose page exists; a row without a page stays quiet.
    rows[0]?.focus();
    await act(async () => { table.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(page.opened).toHaveLength(0);
    rows[1]?.focus();
    await act(async () => { table.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
    expect(page.opened).toContain('/e/catalogue/e3');
  } finally {
    await page.close();
  }
});

test('a search that matches nothing in the chosen area says so, and a filter press writes the address without asking the page again', async () => {
  window.history.replaceState({}, '', '/p/catalogue');
  let followed = 0;
  const follow = (): void => { followed += 1; };
  window.addEventListener('popstate', follow);
  const page = await render([section('catalogue', 'catalogue', {})]);
  try {
    await pickArea(page.container, 'demo.code');
    const search = page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement;
    await act(async () => { search.focus(); });
    // Typing is the page's own state (ALX-3122): a word typed letter by letter never re-asks the page, so the table the
    // reader looks at is the same table node, and the focus stays in the box the reader is typing into.
    await act(async () => { type(search, 'Ф'); });
    const table = page.container.querySelector('[data-testid="catalogue-kinds"]');
    await act(async () => { type(search, 'Фай'); });
    await act(async () => { type(search, 'Файл'); });
    expect(page.container.querySelector('[data-testid="catalogue-kinds"]')).toBe(table);
    expect(document.activeElement).toBe(search);
    expect(followed).toBe(0);
    expect(new URLSearchParams(window.location.search).get('q')).toBe('Файл');
    // The chosen area holds no match while another one does: the page says so instead of standing empty (ALX-3097).
    await act(async () => { type(search, 'Термин'); });
    expect(page.container.querySelector('[data-testid="catalogue-nomatch"]')).not.toBeNull();
    expect(page.container.querySelector('[data-testid="catalogue-total"]')?.textContent).toContain('Показано 0 из 3 видов');
    expect(document.activeElement).toBe(search);
    expect(followed).toBe(0);
  } finally {
    window.removeEventListener('popstate', follow);
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

/** A frame that writes a page's quiet address, as the app does: the test sees the address, never a page load. */
test('a filter press hands the address to the frame, and the page follows an address written outside it', async () => {
  window.history.replaceState({}, '', '/p/catalogue');
  const written: string[] = [];
  const page = await render([section('catalogue', 'catalogue', {})], {}, NAVIGATION, {
    quiet: (address: string) => {
      written.push(address);
      window.history.replaceState({}, '', address === '' ? '/' : address);
      window.dispatchEvent(new CustomEvent(ADDRESS_EVENT, { detail: address }));
    },
  });
  try {
    const search = page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement;
    await act(async () => { type(search, 'Тер'); });
    expect(written.at(-1)).toBe('/p/catalogue?q=%D0%A2%D0%B5%D1%80');
    expect(window.location.search).toContain('q=');
    // A press that clears the slice elsewhere (the menu's own catalogue link, a Back) names the address the page adopts.
    await act(async () => {
      window.history.replaceState({}, '', '/p/catalogue');
      window.dispatchEvent(new CustomEvent(ADDRESS_EVENT, { detail: '/p/catalogue' }));
    });
    expect((page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement).value).toBe('');
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('selection mode keeps its kinds through a filter, marks the plan\'s prerequisite and leads to preparation', async () => {
  const page = await render([section('catalogue', 'catalogue', {})], { select: '1' });
  try {
    await pickArea(page.container, 'demo.docs');
    expect(page.container.querySelectorAll('[data-testid="catalogue-group-check"]').length).toBeGreaterThan(0);
    const gamma = page.container.querySelector('[data-testid="catalogue-kind-check-demo.gamma"]') as HTMLElement;
    // The kit's Checkbox is a Radix button: a full pointer press and click is what a person's press sends.
    await act(async () => {
      gamma.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
      gamma.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
      gamma.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    await settle();
    // The prerequisite the server added stands in the area that holds it, marked and out of reach until its dependant goes.
    await pickArea(page.container, 'demo.code');
    expect(page.container.textContent).toContain('Нужно для Сценарии');
    const alpha = page.container.querySelector('[data-testid="catalogue-kind-check-demo.alpha"]') as HTMLInputElement;
    expect(checkedOf(alpha)).toBe(true);
    expect(alpha.hasAttribute('disabled')).toBe(true);
    expect(buttonReason(alpha)).toBe('Нужно для Сценарии');
    expect(page.container.querySelector('[data-testid="catalogue-selected-count"]')?.textContent).toContain('Выбран 1 вид');
    expect(page.container.querySelector('[data-testid="catalogue-selected-count"]')?.textContent).toContain('добавлена 1 зависимость');
    // The selection survives a filter that hides its area.
    const search = page.container.querySelector('[data-testid="catalogue-search"]') as HTMLInputElement;
    await act(async () => { type(search, 'Файл'); });
    expect(page.container.querySelector('[data-kind="demo.gamma"]')).toBeNull();
    await act(async () => { type(search, ''); });
    await pickArea(page.container, 'demo.docs');
    expect(checkedOf(page.container.querySelector('[data-testid="catalogue-kind-check-demo.gamma"]'))).toBe(true);
    await act(async () => { (page.container.querySelector('[data-testid="catalogue-prepare"]') as HTMLButtonElement).click(); });
    expect(page.opened).toContain('/p/prepare?kinds=demo.gamma');
  } finally {
    await page.close();
  }
});

test('bulk catalogue selection stays in sync with the address when search and show selected hide kinds', async () => {
  const kinds = 'demo.alpha,demo.beta,demo.gamma';
  window.history.replaceState({}, '', `/p/catalogue?select=1&kinds=${encodeURIComponent(kinds)}`);
  const page = await render([section('catalogue', 'catalogue', {})], { select: '1', kinds });
  try {
    const bottom = page.container.querySelector('[data-testid="catalogue-bottom"]')!;
    const showSelected = page.container.querySelector<HTMLButtonElement>('[data-testid="catalogue-show-selected"]')!;
    const filters = showSelected.parentElement!;
    const search = page.container.querySelector<HTMLInputElement>('[data-testid="catalogue-search"]')!;
    const prepare = bottom.querySelector<HTMLButtonElement>('[data-testid="catalogue-prepare"]')!;
    const count = bottom.querySelector('[data-testid="catalogue-selected-count"]')!;
    const clear = (where: Element) => where.querySelector<HTMLButtonElement>('[data-testid="catalogue-clear-selection"]')!;
    const selectAll = (where: Element) => where.querySelector<HTMLButtonElement>('[data-testid="catalogue-select-all"]')!;
    const query = () => new URLSearchParams(window.location.search);

    for (const where of [filters, bottom]) {
      expect(clear(where)?.textContent).toBe('Снять выбор со всего');
      expect(selectAll(where)?.textContent).toBe('Выбрать всё');
    }
    // A kind available to connect is no goal of a fill: the old address's three kinds keep the two the product holds.
    expect(count.textContent).toContain('Выбрано 2 вида');
    await act(async () => { type(search, 'Файл'); });
    await act(async () => { showSelected.click(); });
    expect(kindRows(page.container)).toHaveLength(1);
    expect(query().get('kinds')).toBe(kinds);

    await act(async () => { clear(bottom).click(); });
    expect(count.textContent).toContain('Не выбрано ни одного вида');
    expect(query().get('select')).toBe('1');
    expect(query().has('kinds')).toBe(false);
    expect(prepare.disabled).toBe(true);
    expect(prepare.nextElementSibling?.textContent).toBe('Выберите хотя бы один вид.');
    for (const disabled of page.container.querySelectorAll('button:disabled')) {
      expect(buttonReason(disabled)?.trim().length ?? 0).toBeGreaterThan(0);
    }

    expect(kindRows(page.container)).toHaveLength(0);
    await act(async () => { selectAll(filters).click(); });
    expect(query().has('kinds')).toBe(false);
    await act(async () => { showSelected.click(); });
    await act(async () => { selectAll(filters).click(); });
    expect(count.textContent).toContain('Выбран 1 вид');
    expect(query().get('kinds')).toBe('demo.alpha');
    expect(checkedOf(page.container.querySelector('[data-testid="catalogue-kind-check-demo.alpha"]'))).toBe(true);
    expect(prepare.disabled).toBe(false);

    await act(async () => { clear(filters).click(); });
    expect(count.textContent).toContain('Не выбрано ни одного вида');
    expect(query().has('kinds')).toBe(false);
    await act(async () => { type(search, ''); });
    expect(page.container.querySelectorAll('[data-testid^="catalogue-kind-check-"][data-state="checked"]')).toHaveLength(0);
    await act(async () => { selectAll(bottom).click(); });
    expect(count.textContent).toContain('Выбрано 2 вида');
    // The address names the two kinds the product holds, in code-point order.
    expect(query().get('kinds')).toBe('demo.alpha,demo.gamma');
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test.each([
  // Selecting everything a filter shows chooses the kinds the product holds, never the kinds available to connect.
  ['catalogue-area', 'demo.docs', 'demo.gamma', 'Выбран 1 вид'],
  ['catalogue-taken-filter', 'out', null, 'Не выбрано ни одного вида'],
  ['catalogue-fill-filter', 'plugins', 'demo.alpha,demo.gamma', 'Выбрано 2 вида'],
])('select all uses the %s filter', async (menu, value, kinds, count) => {
  const page = await render([section('catalogue', 'catalogue', {})], { select: '1' });
  try {
    await choose(page.container, menu, value);
    const bottom = page.container.querySelector('[data-testid="catalogue-bottom"]')!;
    const selectAll = bottom.querySelector<HTMLButtonElement>('[data-testid="catalogue-select-all"]')!;
    await act(async () => { selectAll.click(); });
    expect(new URLSearchParams(window.location.search).get('kinds')).toBe(kinds);
    expect(bottom.querySelector('[data-testid="catalogue-selected-count"]')?.textContent).toContain(count);
  } finally {
    await page.close();
    window.history.replaceState({}, '', '/');
  }
});

test('the catalogue lets a dependency cycle selection reach preparation without an agent', async () => {
  const module = { ...BETA, kind: 'demo.module', applicability: applicabilityFor('demo.module') };
  const cycle = { ...BETA, kind: 'demo.cycle', applicability: applicabilityFor('demo.cycle') };
  const navigation = { ...NAVIGATION, kinds: [
    { ...NAVIGATION.kinds[1]!, kind: 'demo.module', many: 'Модули', taken: true },
    { ...NAVIGATION.kinds[2]!, kind: 'demo.cycle', many: 'Циклы зависимостей' },
  ] };
  planAnswer = { plan: { ...ALL_PLAN, kinds: [module, cycle], added: [{ kind: 'demo.module', neededBy: 'demo.cycle' }],
    errors: [{ kind: 'demo.cycle', fields: [], message: 'An input needs the agent' }] } };
  const page = await render([section('catalogue', 'catalogue', {})], { select: '1' }, navigation);
  try {
    const button = page.container.querySelector<HTMLButtonElement>('[data-testid="catalogue-prepare"]')!;
    expect(button.disabled).toBe(true);
    expect(button.nextElementSibling?.textContent).toBe('Выберите хотя бы один вид.');
    await pickArea(page.container, 'demo.docs');
    const check = page.container.querySelector<HTMLButtonElement>('[data-testid="catalogue-kind-check-demo.cycle"]')!;
    await act(async () => { check.click(); });
    await settle();
    expect(page.container.querySelector('[data-details-for="demo.module"] [data-testid="catalogue-agent-line"]')?.textContent).toBe('Заполнит агент');
    expect(button.disabled).toBe(false);
    await act(async () => { button.click(); });
    expect(page.opened).toContain('/p/prepare?kinds=demo.cycle');
  } finally { await page.close(); }
});

test('the preparation panel names a whole unfilled kind and lets a newly picked agent run it', async () => {
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.beta' });
  try {
    const button = page.container.querySelector<HTMLButtonElement>('[data-testid="prepare-run"]')!;
    expect(button.disabled).toBe(true);
    expect(buttonReason(button)).toContain('Запускать нечего');
    for (const disabled of page.container.querySelectorAll('button:disabled')) {
      expect(buttonReason(disabled)?.trim().length ?? 0).toBeGreaterThan(0);
    }
    const unfilled = page.container.querySelector<HTMLDetailsElement>('[data-testid="prepare-unfilled"]');
    expect(unfilled?.open).toBe(true);
    expect(unfilled?.textContent).toContain('Термины останутся пустыми целиком');
    await act(async () => { page.container.querySelector<HTMLButtonElement>('[data-testid="prepare-agent-claude-code"] [role="radio"]')!.click(); });
    await settle();
    const run = page.container.querySelector<HTMLButtonElement>('[data-testid="prepare-run"]')!;
    expect(run.disabled).toBe(false);
    await act(async () => { run.click(); });
    await settle();
    expect(requests.find((request) => request.method === 'POST' && request.path.endsWith('/api/fill-runs'))?.body).toMatchObject({ selected: ['demo.beta'], agent: 'claude-code' });
    expect(page.opened).toContain('/p/run?run=fill-run-2');
  } finally { await page.close(); }
});

test('the preparation panel shows every installed agent beside plugins-only, picks plugins-only by default, and runs the picked agent', async () => {
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    const text = page.container.textContent ?? '';
    expect(text).toContain('Продукт и репозитории');
    expect(text).toContain('Portal');
    expect(text).toContain('app');
    expect(text).toContain('Что заполнится');
    expect(text).toContain('Плагины заполнят: disk');
    expect(text).toContain('Агент заполнит: Определение');
    // Nothing is saved, so «Только плагины» stands, but both installed agents stand beside it: three choices, visible.
    expect(page.container.querySelectorAll('[data-testid="prepare-who"] [role="radio"]').length).toBe(4);
    expect((page.container.querySelector('[data-testid="prepare-agent-omp"] [role="radio"]') as HTMLButtonElement).disabled).toBe(true);
    expect(page.container.querySelector('[data-testid="prepare-agent-state-omp"]')?.textContent).toContain('Не установлен');
    await act(async () => { (page.container.querySelector('[data-testid="prepare-agent-install-omp"]') as HTMLElement).click(); });
    expect(page.opened).toContain('/p/settings');
    expect(page.container.querySelector('[data-testid="prepare-plugins-only"]')?.getAttribute('aria-checked')).toBe('true');
    expect(text).toContain('Claude Code');
    expect(text).toContain('Codex');
    expect(page.container.querySelector('[data-testid="prepare-agent-state-claude-code"]')?.textContent).toBe('Авторизация настроена.');
    // The unfilled fields are one counted line that opens into a row per kind, never a wall of text.
    expect(page.container.querySelector('[data-testid="prepare-unfilled-summary"]')?.textContent).toContain('Останутся пустыми 1 поле в 1 виде');
    expect(page.container.querySelector('[data-testid="prepare-unfilled-kind"]')?.textContent).toContain('Сценарии: Определение');
    // Beside the press stands its estimate: plugins-only names the time alone.
    expect(page.container.querySelector('[data-testid="prepare-estimate"]')?.textContent).toBe('≈ 1 мин');
    expect((page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).disabled).toBe(false);
    expect(page.container.querySelector('[data-testid="prepare-cap"]')).toBeNull();
    // Plugins-only runs no agent, so the bounds of an agent's press are not there to name (ALX-3946).
    expect(page.container.querySelector('[data-testid="prepare-token-cap"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="prepare-retries"]')).toBeNull();
    // Choose Claude Code: its model appears beside the cap.
    const claude = page.container.querySelector('[data-testid="prepare-agent-claude-code"] [role="radio"]') as HTMLButtonElement;
    await act(async () => { claude.click(); });
    await settle();
    expect(page.container.querySelector('[data-testid="prepare-plugins-only"]')?.getAttribute('aria-checked')).toBe('false');
    expect(page.container.querySelector('[data-testid="prepare-agent-claude-code"]')?.getAttribute('data-chosen')).toBe('true');
    // The agent's own model and reasoning level stand beside the cap in the kit's menus, and both follow the press
    // (madarch-64o5.90; the kit's one menu control, madarch-64o5.88).
    expect(page.container.querySelector('[data-testid="prepare-model"]')?.textContent).toContain('Opus');
    expect(page.container.querySelector('[data-testid="prepare-reasoning"]')?.textContent).toContain('Medium');
    expect(page.container.textContent).toContain('Сохранить по умолчанию');
    await choose(page.container, 'prepare-model', 'sonnet');
    // «Сохранить по умолчанию» saves the agent with the pair beside it; the press itself spends nothing.
    await act(async () => { (page.container.querySelector('[data-testid="prepare-save-defaults"]') as HTMLButtonElement).click(); });
    await settle();
    expect(requests.some((one) => one.path.endsWith('/api/agent') && one.method === 'POST' && (one.body as { agent?: string }).agent === 'claude-code')).toBe(true);
    expect(requests.some((one) => one.path.endsWith('/api/product-settings') && one.method === 'POST' && (one.body as { model?: string }).model === 'sonnet' && (one.body as { reasoning?: string }).reasoning === 'medium')).toBe(true);
    // With an agent the estimate also names the pause the product's setting takes (owner's decision, 2026-11-30).
    expect(page.container.querySelector('[data-testid="prepare-estimate"]')?.textContent).toContain('пауза после');
    expect(page.container.querySelector('[data-testid="prepare-estimate"]')?.textContent).toContain('200');
    // The page takes no cap of its own: the pause is the product's setting, named here and changed in Settings.
    expect(page.container.querySelector('[data-testid="prepare-cap"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="prepare-pause-note"]')?.textContent).toContain('на паузу после');
    // Another model is another executor, and so another plan: the panel prepares it before the press confirms it (ALX-4105).
    await settlePress();
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    const pressed = requests.find((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'));
    expect(pressed?.body).toEqual({ selected: ['demo.gamma'], agent: 'claude-code', model: 'sonnet', reasoning: 'medium', tokenCap: null, pluginsOnly: false, planDigest: digestOf({ selected: ['demo.gamma'], agent: 'claude-code', model: 'sonnet', reasoning: 'medium', tokenCap: null, pluginsOnly: false }) });
    expect(page.opened).toContain('/p/run?run=fill-run-2');
  } finally {
    await page.close();
  }
});

test('the preparation names the token limit and the retries, and an empty form sends neither', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  // The panel's own fields are read anew each time: the settings that answer late redraw the card around them.
  const field = (testId: string): HTMLInputElement => page.container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
  const setField = async (testId: string, value: string): Promise<void> => {
    await act(async () => { type(field(testId), value); });
    await settle();
  };
  try {
    await settle();
    // With an agent the two bounds stand beside the pause (ALX-3946), in the kit's own field components.
    expect(field('prepare-token-cap').value).toBe('');
    expect(field('prepare-retries').value).toBe('');
    expect(page.container.querySelector('[data-testid="prepare-bounds"]')?.textContent).toContain('Предел токенов');
    expect(page.container.querySelector('[data-testid="prepare-bounds"]')?.textContent).toContain('Повторов на единицу');
    // An untouched form is the press it was before the fields existed: no cap, and no retries at all.
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(requests.find((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'))?.body)
      .toEqual({ selected: ['demo.gamma'], agent: 'claude-code', model: 'opus', reasoning: 'medium', tokenCap: null, pluginsOnly: false, planDigest: digestOf({ selected: ['demo.gamma'], pluginsOnly: false, agent: 'claude-code', model: 'opus', reasoning: 'medium', tokenCap: null }) });
    // What a person names travels in the press, and the product remembers it for the next preparation.
    await setField('prepare-token-cap', '300000');
    await setField('prepare-retries', '0');
    expect(field('prepare-token-cap').value).toBe('300000');
    expect(field('prepare-retries').value).toBe('0');
    // The bounds are another press, so the panel prepares its plan again and the press confirms that one.
    await settlePress();
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(requests.filter((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs')).at(-1)?.body)
      .toEqual({ selected: ['demo.gamma'], agent: 'claude-code', model: 'opus', reasoning: 'medium', tokenCap: 300_000, retries: 0, pluginsOnly: false, planDigest: digestOf({ selected: ['demo.gamma'], pluginsOnly: false, agent: 'claude-code', model: 'opus', reasoning: 'medium', tokenCap: 300_000, retries: 0 }) });
    expect(requests.some((one) => one.method === 'POST' && one.path.endsWith('/api/product-settings')
      && (one.body as { tokenCap?: number }).tokenCap === 300_000 && (one.body as { retries?: number }).retries === 0)).toBe(true);
  } finally {
    await page.close();
  }
});

test('the bounds the product remembers stand in the next preparation', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  productSettings = { pauseAfterTokens: 200_000, tokenCap: 600_000, retries: 0 };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    await settle();
    expect(page.container.querySelector<HTMLInputElement>('[data-testid="prepare-token-cap"]')?.value).toBe('600000');
    expect(page.container.querySelector<HTMLInputElement>('[data-testid="prepare-retries"]')?.value).toBe('0');
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(requests.find((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'))?.body)
      .toEqual({ selected: ['demo.gamma'], agent: 'claude-code', model: 'opus', reasoning: 'medium', tokenCap: 600_000, retries: 0, pluginsOnly: false, planDigest: digestOf({ selected: ['demo.gamma'], pluginsOnly: false, agent: 'claude-code', model: 'opus', reasoning: 'medium', tokenCap: 600_000, retries: 0 }) });
  } finally {
    await page.close();
  }
});

test('the press confirms the plan the person looked at, and names the same press as its preview', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    await settle();
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    const preview = requests.filter((one) => one.method === 'POST' && one.path.endsWith('/api/fill-plans')).at(-1)?.body as Record<string, unknown>;
    const pressed = requests.find((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'))?.body as Record<string, unknown>;
    const { planDigest, ...named } = pressed;
    // One press reads two answers: the preview asks with exactly what the press names, and the press confirms the digest the
    // preview answered — never a plan the person did not look at (ALX-4105).
    expect(named).toEqual(preview);
    // The digest is the digest of the very body the press names, as the routes prepare it: a digest of another press would
    // be refused by them (ALX-4105).
    expect(planDigest).toBe(digestOf(preview as PlanRequest));
    expect(page.opened).toContain('/p/run?run=fill-run-2');
  } finally {
    await page.close();
  }
});

test('a plan that moved between preview and press does not start, is prepared again, and starts on one confirmation', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  planMovedOnStart = true;
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    await settle();
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    // Nothing started, and the page says in the reader's words that the plan moved — never the command's English sentence.
    expect(page.opened).toEqual([]);
    const notice = page.container.querySelector('[data-testid="prepare-plan-changed"]');
    expect(notice?.textContent).toContain('План заполнения изменился');
    expect(notice?.textContent).not.toContain('The selection, inputs or executor changed.');
    // The plan was prepared again for the same press, and the press asks for one confirmation of the refreshed plan.
    expect(requests.filter((one) => one.method === 'POST' && one.path.endsWith('/api/fill-plans')).at(-1)?.body)
      .toEqual({ selected: ['demo.gamma'], pluginsOnly: false, agent: 'claude-code', model: 'opus', reasoning: 'medium', tokenCap: null });
    expect(page.container.querySelector('[data-testid="prepare-run"]')?.textContent).toBe('Запустить обновлённый план');
    // That one confirmation starts the run, and it names the refreshed plan rather than the one that was refused.
    const starts = (): { body: unknown }[] => requests.filter((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'));
    expect(starts()).toHaveLength(1);
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(starts()).toHaveLength(2);
    expect((starts()[1]?.body as Record<string, unknown>)['planDigest']).not.toBe((starts()[0]?.body as Record<string, unknown>)['planDigest']);
    expect((starts()[1]?.body as Record<string, unknown>)['planDigest']).toBe(digestOf(starts()[1]?.body as PlanRequest));
    expect(page.opened).toContain('/p/run?run=fill-run-2');
  } finally {
    await page.close();
  }
});

test('a press names no agent where no kind leaves a field to one, so an agent that reports nothing cannot break it', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.alpha' });
  try {
    await settle();
    // demo.alpha is filled by plugins alone: the panel shows no executor fields, asks no agent for the choices it would show,
    // and its plan and press name no executor at all (ALX-4105).
    expect(page.container.querySelector('[data-testid="prepare-bounds"]')).toBeNull();
    expect(requests.some((one) => one.path.endsWith('/api/agent-choices'))).toBe(false);
    const named = { selected: ['demo.alpha'], pluginsOnly: false, agent: null, model: null, reasoning: null };
    expect(requests.filter((one) => one.method === 'POST' && one.path.endsWith('/api/fill-plans')).at(-1)?.body).toEqual(named);
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(requests.find((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'))?.body)
      .toEqual({ ...named, planDigest: digestOf(named) });
    expect(page.opened).toContain('/p/run?run=fill-run-2');
  } finally {
    await page.close();
  }
});

test('a press waits for the plan of its own bounds and never starts the plan prepared before them', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    await settle();
    const starts = (): { body: unknown }[] => requests.filter((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'));
    // A bound is another press: the plan on the screen was prepared without it, so the press waits for the plan of its own
    // press instead of starting the one the person no longer sees (ALX-4105).
    await setBound(page.container, 'prepare-token-cap', '300000');
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(starts()).toHaveLength(0);
    expect(page.container.querySelector('[data-testid="prepare-run"]')?.textContent).toBe('Запустить заполнение');
    await settlePress();
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(starts()).toHaveLength(1);
    expect((starts()[0]?.body as Record<string, unknown>)['tokenCap']).toBe(300_000);
    expect((starts()[0]?.body as Record<string, unknown>)['planDigest']).toBe(digestOf(starts()[0]?.body as PlanRequest));
    expect(page.opened).toContain('/p/run?run=fill-run-2');
  } finally {
    await page.close();
  }
});

test('a refusal that arrives after the press changed never asks to confirm a plan of another press', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  planMovedOnStart = true;
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    await settle();
    holdStart = () => undefined;
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    // The person changes a bound while the start is on its way: the screen now shows another press and its own plan.
    await setBound(page.container, 'prepare-token-cap', '300000');
    await settlePress();
    const release = holdStart as unknown as () => void;
    holdStart = null;
    await act(async () => { release(); });
    await settle();
    // The refusal belongs to the press that was attempted: nothing started, and nothing asks to confirm a plan this press
    // did not look at (ALX-4105).
    expect(page.opened).toEqual([]);
    expect(page.container.querySelector('[data-testid="prepare-plan-changed"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="prepare-run"]')?.textContent).toBe('Запустить заполнение');
  } finally {
    await page.close();
  }
});

test('a bound the engine cannot take blocks the press and names the field', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  const setField = async (testId: string, value: string): Promise<void> => {
    const input = page.container.querySelector<HTMLInputElement>(`[data-testid="${testId}"]`)!;
    await act(async () => { type(input, value); });
    await settle();
  };
  try {
    await settle();
    for (const [field, value, reason] of [
      ['token cap', '0', 'Предел токенов'],
      ['token cap', '1.5', 'Предел токенов'],
      ['token cap', '-1', 'Предел токенов'],
      ['retries', '-1', 'Повторов на единицу'],
      ['retries', '2.5', 'Повторов на единицу'],
    ] as const) {
      const fieldId = field === 'token cap' ? 'prepare-token-cap' : 'prepare-retries';
      await setField(fieldId, value);
      const button = page.container.querySelector('[data-testid="prepare-run"]');
      expect(button?.hasAttribute('disabled'), `${field}=${value}`).toBe(true);
      expect(buttonReason(button)).toContain(reason);
      expect(page.container.querySelector('[data-testid="prepare-bounds-note"]')?.textContent).toContain(reason);
      await setField(fieldId, '');
    }
    // An empty field is the engine's own bound again, so the press is free.
    expect(page.container.querySelector('[data-testid="prepare-run"]')?.hasAttribute('disabled')).toBe(false);
  } finally {
    await page.close();
  }
});

test('Run waits for the product\'s saved model, so a press never sends the adapter\'s defaults', async () => {
  savedAgent = { id: 'claude-code', label: 'Claude Code' };
  productSettings = { pauseAfterTokens: 200_000, chosenAgent: { id: 'claude-code', label: 'Claude Code', model: 'sonnet', reasoning: 'high' } };
  holdSettings = () => undefined;
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    // The plan and the agent's choices stand, but the settings that carry the saved pair have not answered: Run waits.
    expect((page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).disabled).toBe(true);
    const release = holdSettings as unknown as () => void;
    holdSettings = null;
    await act(async () => { release(); });
    await settle();
    // The saved pair now stands over the agent's own, and the press sends it — once the plan of that press is prepared.
    expect(page.container.querySelector('[data-testid="prepare-model"]')?.textContent).toContain('Sonnet');
    await settlePress();
    expect((page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    const pressed = requests.find((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'));
    expect(pressed?.body).toEqual({ selected: ['demo.gamma'], agent: 'claude-code', model: 'sonnet', reasoning: 'high', tokenCap: null, pluginsOnly: false, planDigest: digestOf({ selected: ['demo.gamma'], agent: 'claude-code', model: 'sonnet', reasoning: 'high', tokenCap: null, pluginsOnly: false }) });
  } finally {
    await page.close();
  }
});

test('the choices of another agent never stand in for the one just picked', async () => {
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    await act(async () => { (page.container.querySelector('[data-testid="prepare-agent-claude-code"] [role="radio"]') as HTMLButtonElement).click(); });
    await settle();
    expect(page.container.querySelector('[data-testid="prepare-model"]')?.textContent).toContain('Opus');
    // Pick Codex while its choices are held: the previous agent's answer is no answer for this one, and Run waits.
    holdChoices = () => undefined;
    await act(async () => { (page.container.querySelector('[data-testid="prepare-agent-codex"] [role="radio"]') as HTMLButtonElement).click(); });
    await settle();
    expect(page.container.querySelector('[data-testid="prepare-model"]')).toBeNull();
    expect((page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).disabled).toBe(true);
    const release = holdChoices as unknown as () => void;
    holdChoices = null;
    await act(async () => { release(); });
    await settle();
    expect(page.container.querySelector('[data-testid="prepare-model"]')?.textContent).toContain('GPT-5 Codex');
    await settlePress();
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    const pressed = requests.find((one) => one.method === 'POST' && one.path.endsWith('/api/fill-runs'));
    expect(pressed?.body).toEqual({ selected: ['demo.gamma'], agent: 'codex', model: 'gpt-5-codex', reasoning: 'high', tokenCap: null, pluginsOnly: false, planDigest: digestOf({ selected: ['demo.gamma'], agent: 'codex', model: 'gpt-5-codex', reasoning: 'high', tokenCap: null, pluginsOnly: false }) });
  } finally {
    await page.close();
  }
});

test('the product\'s saved agent is the default, and an agent that cannot run is shown with what is missing', async () => {
  savedAgent = { id: 'codex', label: 'Codex' };
  agentOffers[0] = { ...agentOffers[0]!, auth: 'missing' };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    expect(page.container.querySelector('[data-testid="prepare-agent-codex"]')?.getAttribute('data-chosen')).toBe('true');
    expect(page.container.querySelector('[data-testid="prepare-plugins-only"]')?.getAttribute('aria-checked')).toBe('false');
    // Claude Code has no authorization here: its choice stays visible, disabled, and says what is missing in one sentence.
    const claude = page.container.querySelector('[data-testid="prepare-agent-claude-code"] [role="radio"]') as HTMLButtonElement;
    expect(claude.disabled).toBe(true);
    expect(page.container.querySelector('[data-testid="prepare-agent-state-claude-code"]')?.textContent).toContain('Нет авторизации — войдите в Claude Code');
    // No engine word and no machine path on this page: the state and the next step alone (madarch-64o5.90).
    expect(page.container.querySelector('[data-testid="prepare-agent-state-claude-code"]')?.textContent).not.toContain('/opt');
    expect(page.container.querySelector('[data-testid="prepare-agent-state-claude-code"]')?.textContent).not.toContain('адаптер');
    expect(requests.some((one) => one.path.endsWith('/api/agents'))).toBe(true);
  } finally {
    await page.close();
  }
});

test('the prepare page names where the authorization was found, and says plainly when it cannot be determined', async () => {
  agentOffers = [
    { id: 'claude-code', label: 'Claude Code', installed: true, auth: 'configured', authSource: '/home/person/.claude/settings.json apiKeyHelper', authDetail: 'The helper is recognised by its name and never run.', where: '/opt/claude', version: '1.0', install: null },
    { id: 'codex', label: 'Codex', installed: true, auth: 'missing', authSource: '/home/person/.codex', authDetail: '', where: '/opt/codex', version: '2.0', install: null },
    { id: 'omp', label: 'omp', installed: true, auth: 'unknown', authSource: 'none', authDetail: '/home/person/.claude/settings.json cannot be read as a JSON object, so madarch cannot tell whether it configures Claude Code\'s authorization.', where: '/opt/omp', version: '3.0', install: null },
  ];
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    // Configured: the sentence, then the signal that answered (the mockup's source line).
    expect(page.container.querySelector('[data-testid="prepare-agent-state-claude-code"]')?.textContent).toBe('Авторизация настроена.');
    expect(page.container.querySelector('[data-testid="prepare-agent-auth-signal-claude-code"]')?.textContent).toBe('/home/person/.claude/settings.json apiKeyHelper');
    expect(page.container.querySelector('[data-testid="prepare-agent-auth-signal-claude-code"]')?.getAttribute('data-auth-signal')).toBe('configured');
    // Missing: where madarch looked, not a generic advice.
    expect(page.container.querySelector('[data-testid="prepare-agent-state-codex"]')?.textContent).toContain('Нет авторизации — войдите в Codex');
    expect(page.container.querySelector('[data-testid="prepare-agent-auth-signal-codex"]')?.textContent).toBe('/home/person/.codex');
    // Unknown: the page's own sentence of the state, and no signal — the probe explains in English, and an adapter's
    // explanation is no reader's line in a Russian UI (ALX-3122).
    expect(page.container.querySelector('[data-testid="prepare-agent-state-omp"]')?.textContent).toBe('Авторизация не определена.');
    expect(page.container.querySelector('[data-testid="prepare-agent-auth-signal-omp"]')).toBeNull();
    // An undetermined state is not a missing one: the agent stays selectable, and no key or file content appears.
    expect((page.container.querySelector('[data-testid="prepare-agent-omp"] [role="radio"]') as HTMLButtonElement).disabled).toBe(false);
    expect(page.container.textContent).not.toContain('sk-ant');
  } finally {
    await page.close();
  }
});

test('a server refusal is shown in the reader\'s language by its code', async () => {
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    await act(async () => { (page.container.querySelector('[data-testid="prepare-agent-claude-code"] [role="radio"]') as HTMLButtonElement).click(); });
    await settle();
    // A fill takes no cap any more (owner's decision, 2026-11-30): the refusal the page translates is the one an agent
    // fill still gives when the selected kinds leave fields to an agent and none is chosen.
    fillSelectionFailure = { status: 409, body: { error: { message: 'these kinds write their fields to an agent, and none is chosen', code: 'FILL_AGENT_REQUIRED' } } };
    await act(async () => { (page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).click(); });
    await settle();
    const text = page.container.textContent ?? '';
    expect(text).toContain('Выберите агента');
    expect(text).not.toContain('none is chosen');
  } finally {
    await page.close();
  }
});

test('a skipped kind is named and nothing is pressed when no unit would run', async () => {
  planAnswer = { plan: { ...ALL_PLAN, selectedKinds: ['demo.beta'], kinds: [], order: [], units: [], needsAgent: [],
    skipped: [{ kind: 'demo.beta', fields: ['definition'], reason: 'no producer in the manifest' }] } };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.beta' });
  try {
    const text = page.container.textContent ?? '';
    expect(text).toContain('Пропущенные виды');
    expect(text).toContain('Термины');
    expect(buttonReason(page.container.querySelector('[data-testid="prepare-run"]'))).toContain('Запускать нечего');
    expect((page.container.querySelector('[data-testid="prepare-run"]') as HTMLButtonElement).disabled).toBe(true);
  } finally {
    await page.close();
  }
});

test('a skipped kind states its reason in the reader\'s language, and a kind the sidebar leaves out keeps its declared name (ALX-3122)', async () => {
  // The plan names its kinds with the words their declarations give: a kind the left menu leaves out still stands under its
  // name, and a skip is said by the code the plan carries, never by the command's English sentence.
  planAnswer = { plan: { ...ALL_PLAN, selectedKinds: ['demo.blob'], kinds: [{ ...ALPHA, kind: 'demo.blob', labels: { en: { one: 'Content blob', many: 'Content blobs' }, ru: { one: 'Снимок', many: 'Снимки' } } }], order: [], units: [], needsAgent: [],
    skipped: [{ kind: 'demo.blob', fields: [], reason: 'no producer in the manifest', code: 'no-producer' }] } };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.blob' });
  try {
    const text = page.container.textContent ?? '';
    expect(text).toContain('Снимки');
    expect(text).not.toContain('demo.blob');
    expect(text).toContain('в манифесте его ничего не заполняет');
    expect(text).not.toContain('no producer in the manifest');
  } finally {
    await page.close();
  }
});

test('a kind pulled in only as a prerequisite says in the reader\'s language that this fill does not ask for it (ALX-3122)', async () => {
  planAnswer = { plan: { ...ALL_PLAN, selectedKinds: ['demo.gamma'], kinds: [GAMMA], order: [], units: [], needsAgent: [], skipped: [
    { kind: 'demo.alpha', fields: [], reason: 'its prerequisite \"demo.beta\" has no producer in the manifest', code: 'prerequisite-unproduced', subject: 'demo.beta' },
    { kind: 'demo.beta', fields: ['definition'], reason: 'the agent fills it, and this fill does not ask for this kind', code: 'agent-not-asked' },
  ] } };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.gamma' });
  try {
    const text = page.container.textContent ?? '';
    expect(text).toContain('у его предпосылки Термины нет производителя в манифесте');
    expect(text).toContain('его заполняет агент, а это заполнение такой вид не запрашивает');
    expect(text).not.toContain('does not ask for this kind');
    expect(text).not.toContain('has no producer in the manifest');
  } finally {
    await page.close();
  }
});

test('the run page says a live run\'s exchange is still to come, never that the run held no agent work (ALX-3122)', async () => {
  runAnswer = { ...RUN, agentExchanges: [] };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // The exchange is written when the agent's call returns, so a live run says it is coming — after the first long call
    // as much as before the agent starts.
    expect(page.container.querySelector('[data-testid="fill-run-agents"]')?.textContent)
      .toContain('Запуск идёт; сохранённый обмен с агентом появится здесь после завершения его вызова.');
    expect(page.container.textContent).not.toContain('В этом запуске не было работы агента');
  } finally {
    await page.close();
  }
  // A run that finished without one does say it held none: the neutral sentence is a live run's alone.
  runAnswer = { ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, agentExchanges: [] };
  const finished = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(finished.container.querySelector('[data-testid="fill-run-agents"]')?.textContent)
      .toContain('В этом запуске не было работы агента');
  } finally {
    await finished.close();
  }
});

test('the run page shows progress per kind and plugin, a readable log, and controls the run', async () => {
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const text = page.container.textContent ?? '';
    expect(text).toContain('Код · Файлы · disk');
    expect(text).not.toContain('Сценарии');
    // A live run states its progress by the work in flight, never by a count of the engine's units.
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Заполняется…');
    expect(page.container.querySelector('[data-testid="fill-run-group-status"]')?.textContent).toBe('готово 2 / 3');
    expect(text).not.toContain('единиц');
    expect(text).not.toContain('demo.alpha');
    // The log is the words of the run's events, never its trace: no machine path and no forty-character id.
    expect(text).toContain('Запуск начат.');
    expect(text).toContain('Заполнено: Файлы · disk.');
    expect(text).not.toContain('/work/product');
    expect(text).not.toContain('0123456789abcdef0123456789abcdef01234567');
    expect(text).not.toContain('the run started 2 stages');
    // The run journal: the key transitions, a repeated line said once with its count, and every failure with its cause
    // and the next action in words — the raw summaries stay in the detailed logs.
    const journal = page.container.querySelector('[data-testid="fill-run-journal"]');
    expect(journal?.textContent).toContain('Журнал запуска');
    expect(journal?.textContent).toContain('Повтор: Файлы · disk. ×2');
    // The failure's own words stand on the page, with the file and line it stands at, and the next action beside them.
    const causeText = journal?.querySelector('[data-testid="fill-run-journal-cause"]')?.textContent ?? '';
    expect(causeText).toContain('cgroup.ts:1: the cgroup does not hand the cpu, memory, pids controllers');
    // The engine's retry tail is the run's bookkeeping, not the cause: the page states the cause and then what to do.
    expect(causeText).not.toContain('the attempt is retried');
    expect(journal?.querySelector('[data-testid="fill-run-journal-cause"]')?.textContent).toContain('Разрешите плагинам работать без изоляции на странице подготовки');
    // The event's own wrapper sentence stays out: the page shows the cause's words, not the engine's framing of them.
    expect(text).not.toContain('demo.alpha failed');
    // A failure links to its own row in the logs: the run, the unit's name and the error level.
    const rowLink = journal?.querySelector('[data-testid="fill-run-and-logs"]');
    expect(rowLink?.getAttribute('href')).toBe('/p/logs?run=fill-run-1&q=disk%3Ademo.alpha&level=error');
    // The stages are named in the reader's words, never by the engine's key.
    const stages = page.container.querySelector('[data-testid="fill-run-stage-times"]');
    expect(stages?.textContent).toContain('Плагины · 29 с');
    expect(stages?.textContent).not.toContain('plugin-turns');
    const logsLink = page.container.querySelector('[data-testid="fill-run-logs-link"]');
    expect(logsLink?.getAttribute('href')).toBe('/p/logs?run=fill-run-1');
    await act(async () => { (logsLink as HTMLElement).click(); });
    expect(page.opened).toContain('/p/logs?run=fill-run-1');
    // A live run offers «Пауза» and «Остановить».
    const pause = page.container.querySelector('[data-testid="run-pause"]') as HTMLButtonElement;
    await act(async () => { pause.click(); });
    await settle();
    expect(requests.some((one) => one.path.endsWith('/api/fill-runs/fill-run-1/pause') && one.method === 'POST')).toBe(true);
    await act(async () => { (page.container.querySelector('[data-testid="run-stop"]') as HTMLButtonElement).click(); });
    await settle();
    const confirm = document.querySelector('[data-testid="stop-confirm"]') as HTMLButtonElement;
    expect(confirm).not.toBeNull();
    await act(async () => { confirm.click(); });
    await settle();
    const stop = requests.find((one) => one.path.endsWith('/api/fill-runs/fill-run-1/stop'));
    expect(stop?.body).toEqual({ confirm: true });
  } finally {
    await page.close();
  }
});

test('the run page asks its plan for the press, never for the run order with its internal prerequisites', async () => {
  // The order the engine keeps beside a press holds the internal prerequisites a run needs (`system.product`), which the
  // product's manifest declares nowhere: a plan asked for that list is refused, and the page loses the plan's words
  // (madarch-blko). The page asks for the press it was made with, and for nothing the manifest does not declare.
  runAnswer = { ...RUN, selected: ['demo.alpha'], order: ['system.product', 'demo.alpha'] };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const asked = requests
      .filter((one) => one.path.endsWith('/graphql') && typeof (one.body as { query?: unknown } | undefined)?.query === 'string' && ((one.body as { query: string }).query).includes('fillPlan'))
      .map((one) => ((one.body as { variables?: { selected?: readonly string[] } }).variables?.selected));
    expect(asked).toEqual([['demo.alpha']]);
    // What the engine refuses: a kind the product's manifest does not declare (src/knowledge/fill-targets.ts).
    const undeclared = (asked as (readonly string[])[]).flatMap((kinds) => kinds.filter((kind) => !NAVIGATION.kinds.some((one) => one.kind === kind)));
    expect(undeclared).toEqual([]);
    // The page still reads: the line naming the run's kinds is the catalogue's, and the internal prerequisite is not a
    // kind a reader reads.
    expect(page.container.querySelector('[data-testid="fill-run-selection"]')?.textContent).toBe('Файлы');
  } finally {
    await page.close();
  }
});

test('an older run without its original selection asks for the public kinds in its order', async () => {
  runAnswer = { ...RUN, selected: null, order: ['system.product', 'demo.alpha'] };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const asked = requests
      .filter((one) => one.path.endsWith('/graphql') && typeof (one.body as { query?: unknown } | undefined)?.query === 'string' && ((one.body as { query: string }).query).includes('fillPlan'))
      .map((one) => (one.body as { variables?: { selected?: readonly string[]; pluginsOnly?: boolean } }).variables);
    expect(asked).toEqual([{ selected: ['demo.alpha'], pluginsOnly: false }]);
  } finally {
    await page.close();
  }
});

test('the stop confirmation is disabled while the link is away', async () => {
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    await act(async () => { (page.container.querySelector('[data-testid="run-stop"]') as HTMLButtonElement).click(); });
    await settle();
    expect((document.querySelector('[data-testid="stop-confirm"]') as HTMLButtonElement).disabled).toBe(false);
    await act(async () => { reportOffline(); await Promise.resolve(); });
    await settle();
    expect((document.querySelector('[data-testid="stop-confirm"]') as HTMLButtonElement).disabled).toBe(true);
    const before = requests.filter((one) => one.path.endsWith('/stop')).length;
    await act(async () => { (document.querySelector('[data-testid="stop-confirm"]') as HTMLButtonElement).click(); });
    await settle();
    expect(requests.filter((one) => one.path.endsWith('/stop'))).toHaveLength(before);
  } finally {
    await page.close();
    reportOnline();
  }
});

test('a graph-discovered file is shown by path without an empty attachment count', async () => {
  runAnswer = { ...RUN, agentExchanges: [{
    ...EXCHANGE,
    given: { ...EXCHANGE.given, files: [], filesTotal: 0 },
    opened: [{ ...EXCHANGE.opened[0], graph: { kind: 'fixture.file', key: 'a-uid', field: 'source' } }],
  }] };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const card = page.container.querySelector('[data-testid="fill-run-agents"]');
    expect(card?.querySelector('[data-testid="agent-opened"] a')?.textContent).toContain('docs/a.md');
    expect(card?.querySelector('[data-testid="agent-opened"]')?.textContent).not.toContain('a-uid');
    expect(card?.textContent).not.toContain('Файлов передано: 0');
  } finally {
    await page.close();
  }
});

test('the run page shows each agent unit in detail: what it was given, did, returned and cost', async () => {
  runAnswer = { ...RUN, state: 'succeeded', agentExchanges: [EXCHANGE] };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const card = page.container.querySelector('[data-testid="fill-run-agents"]');
    expect(card).not.toBeNull();
    expect(card?.textContent).toContain('Что получил и вернул агент');
    expect(card?.textContent).toContain('Подробно');
    expect(card?.textContent).toContain('Термины');
    // What it was given: the prompt as sent, and how many files it was told about.
    expect(card?.querySelector('[data-testid="agent-prompt"]')?.textContent).toContain('Task: {"kind":"demo.beta"}');
    expect(card?.textContent).toContain('Файлов передано: 1');
    // What it did: the steps, and the file it opened, whose name leads to the source.
    expect(card?.querySelector('[data-testid="agent-steps"]')?.textContent).toContain('Читаю docs/a.md');
    const link = card?.querySelector('[data-testid="agent-opened"] a');
    expect(link?.getAttribute('href')).toBe('/api/source?repo=repo&path=docs%2Fa.md');
    expect(card?.querySelector('[data-testid="agent-opened"]')?.textContent).toContain('repo: docs/a.md');
    // What it returned, what it cost, and the raw record behind the words.
    expect(card?.querySelector('[data-testid="agent-answer"]')?.textContent).toContain('"state":"complete"');
    const tokens = card?.querySelector('[data-testid="agent-tokens"]');
    // The exchange's spend is the same kit row: every category in the legend, the provider's own total in the header —
    // 340, which its four parts (440) do not sum to — and the context window stated under it.
    expect(tokens?.textContent).toContain('Токены');
    const bar = tokens?.querySelector('[data-testid="agent-tokens-bar"]');
    // The header is the provider's own total, and each category keeps its own number in the legend's order: two values
    // swapped between categories fail here, as a total moved into a row would.
    expect(bar?.querySelector('[data-part="total"]')?.textContent).toBe('340');
    expect(legendPairs(bar)).toEqual(['Вход=300', 'Выход=40', 'Запись кэша=25', 'Чтение кэша=75']);
    expect(tokens?.textContent).toContain('Контекст: 1200 из 200000');
    expect(card?.querySelector('[data-testid="agent-raw"]')?.textContent).toContain('Сырой JSON');
    expect(card?.querySelector('[data-testid="agent-failure"]')).toBeNull();
  } finally {
    await page.close();
  }
});

test('a preparation page shows the machine\'s isolation it was handed, and saves the answer it is given', async () => {
  readerSettings = { role: 'everything', asked: true, roles: ['everything'], pluginsUnconfined: null, pluginIsolation: { capable: false, reason: 'this machine does not give madarch a cgroup to limit plugins in' } };
  const page = await render([section('prepare', 'prepare', {})], { kinds: 'demo.alpha' });
  try {
    // The frame asks this machine once; the page never asks the settings route for itself.
    expect(requests.some((one) => one.path.endsWith('/api/settings') && one.method === 'GET')).toBe(false);
    expect(page.container.querySelector('[data-testid="prepare-isolation-question"]')?.textContent).toContain('нельзя изолировать');
    expect(page.container.querySelector('[data-testid="prepare-run"]')?.hasAttribute('disabled')).toBe(true);
    expect(page.container.textContent).not.toContain('MADARCH_PLUGIN_SANDBOX');
    await act(async () => { (page.container.querySelector('[data-testid="prepare-isolation-run"]') as HTMLButtonElement).click(); });
    await settle();
    expect(requests.some((one) => one.path.endsWith('/api/settings') && one.method === 'POST' && (one.body as { pluginsUnconfined?: boolean }).pluginsUnconfined === true)).toBe(true);
  } finally { await page.close(); }
  // The frame reads the settings again and hands the page the answer: the question is gone and the choice stands.
  readerSettings = { role: 'everything', asked: true, roles: ['everything'], pluginsUnconfined: true, pluginIsolation: { capable: false, reason: 'this machine does not give madarch a cgroup to limit plugins in' } };
  const after = await render([section('prepare', 'prepare', {})], { kinds: 'demo.alpha' });
  try {
    expect(after.container.querySelector('[data-testid="prepare-isolation-question"]')).toBeNull();
    expect(after.container.querySelector('[data-testid="prepare-isolation-unconfined"]')?.textContent).toContain('без изоляции');
    expect(after.container.querySelector('[data-testid="prepare-isolation-link"]')).not.toBeNull();
    expect(after.container.textContent).not.toContain('MADARCH_PLUGIN_SANDBOX');
  } finally { await after.close(); }
});

/**
 * A run's stop is said in the reader's words from what its producers recorded (ADR 0042, U1): a partial answer with facts,
 * a zero-fact abstention, an inapplicable search and a person's stop are four different ends, and the page states which one
 * it is with the producer's own reason rather than with the words of an engine sentence.
 */
test('a partial run that published facts says so and quotes the producer\'s own reason', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 3,
    selected: ['demo.beta'], order: ['demo.beta'],
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [{ plugin: 'agent-fill', kind: 'demo.beta', created: 3, updated: 0 }], entityTotals: [{ kind: 'demo.beta', created: 3, updated: 0 }],
    outcomes: [{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'completed', end: 'partial', produced: 3, reason: 'прочитал docs/a.md, но не смог открыть docs/b.md' }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-final"]')?.getAttribute('data-stop')).toBe('partial-facts');
    expect(page.container.querySelector('[data-testid="fill-run-stop"]')?.textContent).toContain('Собрано то, что удалось прочитать');
    // The producer's own words are quoted as text; the page never claims to have translated them.
    expect(page.container.querySelector('[data-testid="fill-run-stop-reason"]')?.textContent).toContain('прочитал docs/a.md, но не смог открыть docs/b.md');
    // The producer's rows are narrowed by the unit itself, section included: two partitions are two rows.
    expect(page.container.querySelector('[data-testid="fill-run-stop-producer"]')?.getAttribute('href')).toContain('/p/logs?run=fill-run-1&q=agent-fill%3Ademo.beta');
    // No unit is blocked here, so no engine sentence is offered as the cause.
    expect(page.container.querySelector('[data-testid="fill-run-stop-technical"]')).toBeNull();
  } finally { await page.close(); }
});

test('a zero-fact abstention is its own end and asks for data, never blames a cause to fix', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 0,
    selected: ['demo.beta'], order: ['demo.beta'],
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'abstained', end: 'complete', produced: 0, reason: 'таких документов в продукте нет' }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const final = page.container.querySelector('[data-testid="fill-run-final"]');
    expect(final?.getAttribute('data-stop')).toBe('abstained');
    expect(final?.textContent).toContain('Производитель сообщил, что фактов нет');
    expect(final?.textContent).toContain('Добавьте данные, которые читает вид');
    expect(final?.textContent).not.toContain('Исправьте причину');
    expect(page.container.querySelector('[data-testid="fill-run-stop-reason"]')?.textContent).toContain('таких документов в продукте нет');
    expect(page.container.textContent).not.toContain('Собрано то, что удалось прочитать');
  } finally { await page.close(); }
});

/**
 * A run whose producers ended inapplicable, or published what they could read while their coverage was complete, still
 * ends `succeeded` (ADR 0042, U1): the explanation is on the page for that run too, stated quietly because the run itself
 * is not a problem.
 */
test('a successful run still explains an inapplicable search and a partial answer', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: 0,
    selected: ['demo.beta'], order: ['demo.beta'],
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'inapplicable', end: 'inapplicable', produced: 0, reason: 'в продукте нет таких документов' }],
    events: [],
  };
  const inapplicable = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(inapplicable.container.querySelector('[data-testid="fill-run-final"]')).toBeNull();
    expect(inapplicable.container.querySelector('[data-testid="fill-run-note"]')?.getAttribute('data-stop')).toBe('inapplicable');
    expect(inapplicable.container.querySelector('[data-testid="fill-run-note"]')?.textContent).toContain('Искать было нечего');
    expect(inapplicable.container.querySelector('[data-testid="fill-run-stop-reason"]')?.textContent).toContain('в продукте нет таких документов');
  } finally { await inapplicable.close(); }
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: 3,
    selected: ['demo.beta'], order: ['demo.beta'],
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [{ plugin: 'agent-fill', kind: 'demo.beta', created: 3, updated: 0 }], entityTotals: [{ kind: 'demo.beta', created: 3, updated: 0 }],
    outcomes: [{ unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'completed', end: 'partial', produced: 3, reason: 'открыл docs/a.md, docs/b.md не нашёл' }],
    events: [],
  };
  const partial = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(partial.container.querySelector('[data-testid="fill-run-final"]')).toBeNull();
    expect(partial.container.querySelector('[data-testid="fill-run-note"]')?.getAttribute('data-stop')).toBe('partial-facts');
    expect(partial.container.querySelector('[data-testid="fill-run-stop"]')?.textContent).toContain('Собрано то, что удалось прочитать');
    expect(partial.container.querySelector('[data-testid="fill-run-stop-reason"]')?.textContent).toContain('docs/b.md не нашёл');
  } finally { await partial.close(); }
});

/**
 * In a mixed run the explanation names the producer that left the work incomplete (ADR 0042, U1): a clean answer with
 * facts is not the cause, and an `unchanged` completion publishes nothing of its own whatever count it inherited.
 */
test.each(['abstained', 'failed'] as const)('a mixed run shows the reason of the producer that %s', async (outcome) => {
  planAnswer = { plan: AGENT_PLAN };
  const failed = outcome === 'failed';
  const reason = failed ? 'workspace routing discovery failed' : 'сценариев в репозитории нет';
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: failed ? 1 : 2, records: 3,
    selected: ['demo.beta', 'demo.gamma'], order: ['demo.beta', 'demo.gamma'],
    groups: [
      { kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.gamma', group: 'docs', plugin: 'agent-fill', done: failed ? 0 : 1, total: 1, state: failed ? 'failed' : 'published', phase: failed ? 'failed' : 'done' },
    ],
    units: [
      { unitId: 'agent-fill:demo.beta', stage: 'agent-fill:demo.beta', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'agent-fill:demo.gamma', stage: 'agent-fill:demo.gamma', scope: 'demo.gamma', status: failed ? 'failed' : 'published', phase: failed ? 'failed' : 'done', generation: 1, attempts: 1 },
    ],
    entities: [{ plugin: 'agent-fill', kind: 'demo.beta', created: 3, updated: 0 }], entityTotals: [{ kind: 'demo.beta', created: 3, updated: 0 }],
    outcomes: [
      { unitId: 'agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'completed', end: 'complete', produced: 3 },
      { unitId: 'agent-fill:demo.gamma', generation: 1, kind: 'demo.gamma', plugin: 'agent-fill', outcome, end: failed ? 'partial' : 'complete', produced: 0, reason },
    ],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const final = page.container.querySelector('[data-testid="fill-run-final"]');
    expect(final?.getAttribute('data-stop')).toBe(outcome);
    expect(page.container.querySelector('[data-testid="fill-run-stop-answer"]')?.textContent).toContain('Сценарии (Агент)');
    expect(page.container.querySelector('[data-testid="fill-run-stop-answer"]')?.textContent).not.toContain('Термины');
    expect(page.container.querySelector('[data-testid="fill-run-stop-reason"]')?.textContent).toContain(reason);
  } finally { await page.close(); }
});

test('a person\'s stop is its own end, quietly stated', async () => {
  runAnswer = {
    ...RUN, state: 'cancelled', phase: 'stopped', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 2,
    entities: [], entityTotals: [], outcomes: [], events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-final"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="fill-run-note"]')?.getAttribute('data-stop')).toBe('stopped');
    expect(page.container.querySelector('[data-testid="fill-run-stop"]')?.textContent).toContain('остановлен человеком');
  } finally { await page.close(); }
});

/**
 * A run that published its entities and ended for no cause still asked a person something (ALX-3472; the review's fifth
 * finding): the question card is the run's own, so it stands on the page whether or not an explanation of the end exists.
 */
test('a run with no cause to explain still shows the questions it opened', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: 3,
    selected: ['demo.beta'], order: ['demo.beta'],
    groups: [{ kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'plugin-turns/agent-fill:demo.beta', stage: 'plugin-turns', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [{ plugin: 'agent-fill', kind: 'demo.beta', created: 3, updated: 0 }], entityTotals: [{ kind: 'demo.beta', created: 3, updated: 0 }],
    outcomes: [{ unitId: 'plugin-turns/agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'completed', end: 'complete', produced: 3 }],
    questions: [{ kind: 'question', uid: 'question-2', text: 'Should the glossary keep this term?', answer: 'Yes, kept.', unit: 'plugin-turns/agent-fill:demo.beta' }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // No explanation of the end stands, and the question does not depend on one.
    expect(page.container.querySelector('[data-testid="fill-run-final"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="fill-run-note"]')).toBeNull();
    const questions = page.container.querySelector('[data-testid="fill-run-questions-card"]');
    expect(questions?.querySelector('[data-testid="fill-run-questions-title"]')?.textContent).toBe('Вопросы этого запуска');
    expect(questions?.querySelector('[data-testid="fill-run-question"]')?.getAttribute('data-answered')).toBe('yes');
    expect(questions?.querySelector('[data-testid="fill-run-question-answer"]')?.textContent).toBe('Yes, kept.');
    expect(questions?.querySelector('[data-testid="fill-run-question-link"]')?.textContent).toBe('Открыть вопрос');
  } finally { await page.close(); }
});

/**
 * A dependant waits on the producer the run recorded, and that producer's own completion says why (ADR 0042, U1): the kind
 * and the plugin are named, the producer's answer is quoted, its rows are one press away, and the engine sentence stays in
 * the secondary layer where a person who wants the machine's words opens it — never in the journal as the cause.
 */
test('a blocked dependant names the producer it waits on, its outcome and its own reason', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 0,
    selected: ['demo.beta', 'demo.gamma'], order: ['demo.beta', 'demo.gamma'],
    groups: [
      { kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.gamma', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'published', phase: 'done' },
    ],
    units: [
      { unitId: 'plugin-turns/agent-fill:demo.beta', stage: 'plugin-turns', scope: 'demo.beta', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'plugin-turns/agent-fill:demo.gamma', stage: 'plugin-turns', scope: 'demo.gamma', status: 'blocked', phase: 'waiting', generation: 1, attempts: 0,
        blockedBecause: 'required producer plugin-turns/agent-fill:demo.beta generation 1 did not complete successfully (abstained)',
        wait: { cause: 'producer', unitId: 'plugin-turns/agent-fill:demo.beta', generation: 1, completion: { unitId: 'plugin-turns/agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'abstained', end: 'complete', produced: 0, reason: 'таких документов в продукте нет' } } },
    ],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'plugin-turns/agent-fill:demo.beta', generation: 1, kind: 'demo.beta', plugin: 'agent-fill', outcome: 'abstained', end: 'complete', produced: 0, reason: 'таких документов в продукте нет' }],
    // The question the abstaining agent opened: its own words, and the page a person answers it on (ALX-3472).
    questions: [{ kind: 'question', uid: 'question-1', text: 'I opened a question on the product entity', answer: null, unit: 'plugin-turns/agent-fill:demo.beta' }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-final"]')?.getAttribute('data-stop')).toBe('dependency-blocked');
    const stop = page.container.querySelector('[data-testid="fill-run-stop"]')?.textContent ?? '';
    expect(stop).toContain('Работа «Термины (Агент)» не завершилась');
    expect(stop).toContain('фактов нет: данных не нашлось');
    expect(page.container.querySelector('[data-testid="fill-run-stop-reason"]')?.textContent).toContain('таких документов в продукте нет');
    // The run's questions stand on the page in the agent's own words, labelled as its words, and lead to the page where
    // a person answers them (the answer form is the Problems row's, ALX-3472).
    const questions = page.container.querySelector('[data-testid="fill-run-questions-card"]');
    expect(questions?.querySelector('[data-testid="fill-run-questions-title"]')?.textContent).toBe('Вопросы этого запуска');
    expect(questions?.querySelector('[data-testid="fill-run-question-text"]')?.textContent).toContain('I opened a question on the product entity');
    expect(questions?.textContent).toContain('Слова агента, как он их написал');
    expect(questions?.querySelector('[data-testid="fill-run-question"]')?.getAttribute('data-answered')).toBe('no');
    expect(questions?.querySelector('[data-testid="fill-run-question-link"]')?.getAttribute('href')).toMatch(/^\/e\/question\//);
    expect(questions?.querySelector('[data-testid="fill-run-question-link"]')?.textContent).toBe('Ответить на вопрос');
    // The waiting unit says the same thing beside the producer it waits on, and its rows are linked by the full unit id.
    const waits = page.container.querySelector('[data-testid="fill-run-unit-waits"]')?.textContent ?? '';
    expect(waits).toContain('Ждёт: Термины (Агент)');
    expect(page.container.querySelector('[data-testid="fill-run-unit-producer"]')?.getAttribute('href')).toContain('q=plugin-turns%2Fagent-fill%3Ademo.beta');
    // The next action matches the cause: a dependency, never a plugin to blame for a name that holds "plugin".
    expect(page.container.querySelector('[data-testid="fill-run-final"]')?.textContent).toContain('Сначала заполните вид, который читает этот');
    // The recorded engine sentence is the secondary layer, not the cause a reader is given — and the journal holds no copy.
    expect(stop).not.toContain('required producer');
    expect(page.container.querySelector('[data-testid="fill-run-journal"]')?.textContent).not.toContain('required producer');
    const technical = page.container.querySelector('[data-testid="fill-run-stop-technical"]');
    expect(technical?.textContent).toContain('required producer plugin-turns/agent-fill:demo.beta generation 1 did not complete successfully (abstained)');
  } finally { await page.close(); }
});

/**
 * The run the owner pressed on 13.12 (ALX-3959): «Термины» did not start because its parent «Домены» generation 3 was a
 * generation an earlier run had left, with the answer that it found none. The card says that wait and that answer — never
 * «everything was already written» — names the generation and the run that produced it, and reaches the question that
 * generation's attempt opened on the question's own page.
 */
test('a skip caused by a reused producer names the generation, its answer and the question', async () => {
  const domain = { ...NAVIGATION.kinds[0]!, kind: 'demo.domain', one: 'Домен', many: 'Домены', definition: 'Домен продукта', group: 'demo.docs', taken: true, count: 0, entryId: 'e5' };
  const term = { ...NAVIGATION.kinds[1]!, kind: 'demo.term', one: 'Термин', many: 'Термины', definition: 'Термин продукта', group: 'demo.docs', taken: true, count: 0, entryId: 'e6' };
  const navigation = { ...NAVIGATION, kinds: [domain, term] };
  const asked = 'fd3dc5be-8e95-5534-a97c-c059af4efa55';
  const completion = {
    unitId: 'plugin-turns/agent-fill:demo.domain', generation: 3, kind: 'demo.domain', plugin: 'agent-fill',
    outcome: 'abstained', answer: 'abstained', reused: true, producedIn: 'fill-20261210T063401705Z', produced: 0,
    reason: 'the agent found no domain in this repository',
  };
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 0,
    selected: ['demo.domain', 'demo.term'], order: ['demo.domain', 'demo.term'],
    groups: [
      { kind: 'demo.domain', group: 'docs', plugin: 'agent-fill', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.term', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'skipped', phase: 'skipped' },
    ],
    units: [
      { unitId: 'plugin-turns/agent-fill:demo.domain', stage: 'plugin-turns', scope: 'demo.domain', status: 'published', phase: 'done', generation: 3, attempts: 1 },
      // The wait the orchestrator records for a role a kind's key edges require: `missing-parent` names the role and the
      // producer generation it checked, never the `producer` cause of an `after` edge (the review of ALX-3959, finding 1).
      { unitId: 'plugin-turns/agent-fill:demo.term', stage: 'plugin-turns', scope: 'demo.term', status: 'skipped', phase: 'skipped', generation: 1, attempts: 0,
        wait: { cause: 'missing-parent', parentKind: 'demo.domain', unitId: 'plugin-turns/agent-fill:demo.domain', generation: 3, completion,
          questions: [{ kind: 'question', uid: asked, text: 'Which business areas does madarch serve, and which of them are in scope for the first release?', answer: null }] } },
    ],
    entities: [], entityTotals: [], outcomes: [completion], events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' }, navigation);
  try {
    // The title states what the run waits on and what that producer answered, never that everything was already written.
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не создано: ждёт «Домены» (ответ: не нашёл)');
    // The row states the role that stood empty, the producer the run checked, the generation and that generation's own
    // answer — a card that names only the role leaves the reader without the facts the skip is about (finding 1).
    const waits = page.container.querySelector('[data-testid="fill-run-unit-waits"]')?.textContent ?? '';
    expect(waits).toContain('Нет обязательного родителя вида «Домены».');
    expect(waits).toContain('Домены (agent-fill)');
    expect(waits).toContain('поколение 3');
    expect(waits).toContain('фактов нет: данных не нашлось');
    // The producer's own reason follows it, as the run recorded it.
    expect(waits).toContain('Причина производителя: «the agent found no domain in this repository»');
    // The record is the earlier run's, and the row says which run produced it.
    expect(page.container.querySelector('[data-testid="fill-run-unit-reused"]')?.textContent).toContain('fill-20261210T063401705Z');
    // The question that generation asked opens on its own page, the address the Problems listing links.
    expect(page.container.querySelector('[data-testid="fill-run-unit-question-link"]')?.getAttribute('href')).toBe(`/e/question/${asked}`);
    expect(page.container.querySelector('[data-testid="fill-run-unit-question-link"]')?.textContent).toBe('Ответить на вопрос');
    // The question's own words stand beside the link: several questions of one generation are told apart, not three
    // identical «Ответить на вопрос» rows (finding 5).
    expect(page.container.querySelector('[data-testid="fill-run-unit-question-text"]')?.textContent)
      .toBe('«Which business areas does madarch serve, and which of them are in scope for the first release?»');
    // The trace is named by the run itself: «Все» in the source menu does not promise it.
    expect(page.container.querySelector('[data-testid="fill-run-trace-link"]')?.getAttribute('href')).toBe('/p/logs?run=fill-run-1&source=trace');
  } finally { await page.close(); }
});

/** A generation whose attempts hold no question of its own says the record is missing instead of staying silent. */
test('a reused generation without a recorded question states the limit', async () => {
  const domain = { ...NAVIGATION.kinds[0]!, kind: 'demo.domain', one: 'Домен', many: 'Домены', definition: 'Домен продукта', group: 'demo.docs', taken: true, count: 0, entryId: 'e5' };
  const term = { ...NAVIGATION.kinds[1]!, kind: 'demo.term', one: 'Термин', many: 'Термины', definition: 'Термин продукта', group: 'demo.docs', taken: true, count: 0, entryId: 'e6' };
  const navigation = { ...NAVIGATION, kinds: [domain, term] };
  const completion = {
    unitId: 'plugin-turns/agent-fill:demo.domain', generation: 3, kind: 'demo.domain', plugin: 'agent-fill',
    outcome: 'abstained', answer: 'abstained', reused: true, producedIn: 'fill-20261210T063401705Z', produced: 0,
  };
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 0,
    selected: ['demo.domain'], order: ['demo.domain'],
    groups: [{ kind: 'demo.term', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'skipped', phase: 'skipped' }],
    units: [{ unitId: 'plugin-turns/agent-fill:demo.term', stage: 'plugin-turns', scope: 'demo.term', status: 'skipped', phase: 'skipped', generation: 1, attempts: 0,
      wait: { cause: 'missing-parent', parentKind: 'demo.domain', unitId: 'plugin-turns/agent-fill:demo.domain', generation: 3, completion, questions: [] } }],
    entities: [], entityTotals: [], outcomes: [completion], events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' }, navigation);
  try {
    expect(page.container.querySelector('[data-testid="fill-run-unit-question-missing"]')?.textContent).toBe('Вопрос этого поколения в графе не записан.');
    expect(page.container.querySelector('[data-testid="fill-run-unit-question-link"]')).toBeNull();
  } finally { await page.close(); }
});

/**
 * A healthy repeat (the review of ALX-3959, finding 2): every unit was inherited from the run before, and each of those
 * records says it found its entities already written. The title says the run changed nothing, never that a producer found
 * no entity — that sentence contradicted the run's own rows.
 */
test('a healthy repeat whose every unit was inherited says nothing changed, never that nothing was found', async () => {
  const outcome = {
    unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk',
    outcome: 'unchanged', answer: 'unchanged', reused: true, producedIn: 'fill-20261210T063401705Z', produced: 12,
  };
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 1, records: 0,
    selected: ['demo.alpha'], order: ['demo.alpha'],
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [], outcomes: [outcome], events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не изменено: всё уже было записано');
    expect(page.container.querySelector('[data-testid="fill-run-group-result"]')?.textContent).toBe('Ничего не изменено: всё уже было записано');
  } finally { await page.close(); }
});

/**
 * A blocked run whose prerequisite ran in this run and changed nothing (the review of ALX-3959, finding 2, case 2): the
 * live `unchanged` record answers nothing about the skip the reader has to act on, so the title states the wait, and only
 * a run that was not blocked says «ничего не изменено».
 */
test('a blocked run states what it waits on even when a prerequisite ran and changed nothing', async () => {
  const domain = { ...NAVIGATION.kinds[0]!, kind: 'demo.domain', one: 'Домен', many: 'Домены', definition: 'Домен продукта', group: 'demo.docs', taken: true, count: 0, entryId: 'e5' };
  const term = { ...NAVIGATION.kinds[1]!, kind: 'demo.term', one: 'Термин', many: 'Термины', definition: 'Термин продукта', group: 'demo.docs', taken: true, count: 0, entryId: 'e6' };
  const navigation = { ...NAVIGATION, kinds: [domain, term] };
  const prerequisite = { unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'unchanged', produced: 12 };
  const completion = {
    unitId: 'plugin-turns/agent-fill:demo.domain', generation: 1, kind: 'demo.domain', plugin: 'agent-fill',
    outcome: 'abstained', answer: 'abstained', reused: true, producedIn: 'fill-20261210T063401705Z', produced: 0,
  };
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 0,
    selected: ['demo.alpha', 'demo.domain', 'demo.term'], order: ['demo.alpha', 'demo.domain', 'demo.term'],
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.term', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'skipped', phase: 'skipped' },
    ],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'plugin-turns/agent-fill:demo.term', stage: 'plugin-turns', scope: 'demo.term', status: 'skipped', phase: 'skipped', generation: 1, attempts: 0,
        wait: { cause: 'missing-parent', parentKind: 'demo.domain', unitId: completion.unitId, generation: completion.generation, completion } },
    ],
    entities: [], entityTotals: [], outcomes: [prerequisite, completion], events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' }, navigation);
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не создано: ждёт «Домены» (ответ: не нашёл)');
  } finally { await page.close(); }
});

/**
 * A block an older build recorded names no generation, and the run may hold several answers of that producer: the page
 * names the unit and its rows and never borrows another generation's answer (ADR 0042, U1).
 */
test('a wait without a recorded completion still names the unit and its rows', async () => {
  planAnswer = { plan: AGENT_PLAN };
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 0,
    selected: ['demo.beta'], order: ['demo.beta'],
    groups: [{ kind: 'demo.gamma', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'published', phase: 'done' }],
    units: [
      { unitId: 'plugin-turns/agent-fill:demo.gamma', stage: 'plugin-turns', scope: 'demo.gamma', status: 'blocked', phase: 'waiting', generation: 1, attempts: 0,
        blockedBecause: 'required producer plugin-turns/agent-fill:demo.beta did not complete successfully (failed)',
        wait: { cause: 'producer', unitId: 'plugin-turns/agent-fill:demo.beta' } },
    ],
    entities: [], entityTotals: [], outcomes: [], events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-unit-waits"]')?.textContent).toContain('завершение этого производителя в запуске не записано');
    expect(page.container.querySelector('[data-testid="fill-run-unit-producer"]')?.getAttribute('href')).toContain('q=plugin-turns%2Fagent-fill%3Ademo.beta');
    // No completion is claimed, so no reason and no producer row are quoted as if one were known.
    expect(page.container.querySelector('[data-testid="fill-run-unit-waits"]')?.textContent).not.toContain('Причина производителя');
  } finally { await page.close(); }
});

/**
 * A unit that lost its lease and spent its retries is failed with no producer completion (src/fill/orchestrator.ts): the
 * page states that plainly and offers the logs, never a sentence missing the outcome it would interpolate.
 */
test('a failure without a producer completion says so, without a missing value', async () => {
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 0, records: 0,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 0, total: 1, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'failed', phase: 'failed', generation: 1, attempts: 3 }],
    entities: [], entityTotals: [], outcomes: [], events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const final = page.container.querySelector('[data-testid="fill-run-final"]');
    expect(final?.getAttribute('data-stop')).toBe('failed');
    expect(final?.textContent).toContain('своего завершения производитель не записал');
    expect(final?.textContent).toContain('Откройте подробные журналы этого запуска');
    expect(page.container.querySelector('[data-testid="fill-run-retry"]')).not.toBeNull();
  } finally { await page.close(); }
});

/**
 * A record saved before the run projected its waits keeps a useful, localized fallback (ADR 0042, U1): the skip names the
 * failed unit it waits on, and a skip that names no unit says the run itself ended.
 */
test('a skipped unit names the failed unit it waits on, and an older record keeps a localized fallback', async () => {
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null, publishedUnits: 1, records: 1,
    selected: ['demo.alpha'], order: ['demo.alpha'],
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 2, state: 'failed', phase: 'failed' }],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:c', status: 'skipped', phase: 'skipped', skippedBecause: 'unit disk:demo.alpha generation 1 failed', generation: 1, attempts: 1,
        wait: { cause: 'failed-unit', unitId: 'disk:demo.alpha', generation: 1, completion: { unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0 } } },
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file:d', status: 'skipped', phase: 'skipped', skippedBecause: 'the run ended partially', generation: 1, attempts: 1 },
    ],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0 }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const units = page.container.querySelector('[data-testid="fill-run-units"]')?.textContent ?? '';
    expect(units).toContain('не удалось заполнить Файлы · disk');
    expect(units).toContain('Пропущено: запуск завершился');
    // The page reads no sentence of its own: the id comes from the projection, and no record is parsed here.
    expect(units).not.toContain('generation 1 failed');
  } finally { await page.close(); }
});

test('a kind the run is working on states its done-of-total count in the row header and its own thin bar', async () => {
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const group = page.container.querySelector('[data-testid="fill-run-group"]');
    expect(group?.getAttribute('data-state')).toBe('working');
    // The header is one line: the kind and its plugin on the left, the live count on the right (ALX-3435).
    const head = group?.querySelector('[data-testid="fill-run-group-head"]');
    const status = head?.querySelector('[data-testid="fill-run-group-status"]');
    expect(status?.textContent).toBe('готово 2 / 3');
    // Digits of a changing count keep their place, so the row does not jitter while it works.
    expect(status?.className).toContain('tabular-nums');
    // The bar is the live kind's own, thinner than the run's bar, and it stands under the header, never in it.
    const bar = group?.querySelector('[data-testid="fill-run-group-progress"]');
    expect(bar?.getAttribute('role')).toBe('progressbar');
    expect(bar?.getAttribute('aria-valuenow')).toBe('2');
    expect(bar?.className).toContain('h-1.5');
    expect(head?.contains(bar ?? null)).toBe(false);
    // No paragraph in the row: the page's `main p` margin is what glued a bar to the kind below it.
    expect(group?.querySelector('p')).toBeNull();
  } finally { await page.close(); }
});

test('a kind that settled with nothing written keeps a compact status and no full bar', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 3, total: 3, state: 'published', phase: 'done' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const group = page.container.querySelector('[data-testid="fill-run-group"]');
    expect(group?.getAttribute('data-state')).toBe('settled');
    // Nothing was written of this kind: the row says it in words and draws no bar for work that never started.
    expect(group?.querySelector('[role="progressbar"]')).toBeNull();
    expect(group?.querySelector('[data-testid="fill-run-group-progress"]')).toBeNull();
    // The status is compact and quiet: a minus for a kind that found nothing, and the word beside it in a muted tone.
    const status = group?.querySelector('[data-testid="fill-run-group-status"]');
    expect(status?.textContent?.trim()).toBe('Готово');
    // The mark takes the tone of the word beside it, so neither is louder than a step that wrote nothing.
    expect(status?.querySelector('svg.lucide-minus')).not.toBeNull();
    expect(status?.className).toContain('text-muted');
    const result = group?.querySelector('[data-testid="fill-run-group-result"]');
    expect(result?.textContent).toContain('Ничего не создано');
    expect(result?.className).toContain('text-muted');
    expect(group?.querySelector('p')).toBeNull();
  } finally { await page.close(); }
});

test('a kind that settled with a result states the count in the main tone and draws no full bar', async () => {
  runAnswer = {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, records: 4,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 3, total: 3, state: 'published', phase: 'done' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 }],
    entities: [{ plugin: 'disk', kind: 'demo.alpha', created: 3, updated: 1 }], entityTotals: [{ kind: 'demo.alpha', created: 3, updated: 1 }],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'completed', produced: 4 }],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const group = page.container.querySelector('[data-testid="fill-run-group"]');
    expect(group?.querySelector('[role="progressbar"]')).toBeNull();
    // What the run wrote stands on its own line in the main tone, so a real result is told apart from a step that wrote
    // nothing at a glance.
    const result = group?.querySelector('[data-testid="fill-run-group-result"]');
    expect(result?.textContent).toBe('Файлы: создано 3, изменено 1');
    expect(result?.className).toContain('font-medium');
    expect(result?.className).not.toContain('text-muted');
    // The status says it finished, with the drawn check that carries the ink's own tone.
    const status = group?.querySelector('[data-testid="fill-run-group-status"]');
    expect(status?.textContent?.trim()).toBe('Готово');
    expect(status?.querySelector('svg.lucide-check')).not.toBeNull();
    // The mark stands in the ink's own tone while the word beside it stays secondary.
    expect(status?.className).not.toContain('text-muted');
    expect(status?.querySelector('span.text-secondary')?.textContent).toBe('Готово');
  } finally { await page.close(); }
});

test('a kind that waits keeps one compact line, no bar and no result line', async () => {
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 0, total: 2, state: 'waiting', phase: 'waiting' }],
    entities: [], entityTotals: [], outcomes: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const group = page.container.querySelector('[data-testid="fill-run-group"]');
    expect(group?.querySelector('[role="progressbar"]')).toBeNull();
    expect(group?.querySelector('[data-testid="fill-run-group-result"]')).toBeNull();
    const status = group?.querySelector('[data-testid="fill-run-group-status"]');
    expect(status?.textContent).toBe('Ожидает');
    expect(status?.className).toContain('text-muted');
  } finally { await page.close(); }
});

test('a failed kind wears the solid badge and a skipped one the outline badge', async () => {
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    selected: ['demo.alpha', 'demo.beta'], order: ['demo.alpha', 'demo.beta'],
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 0, total: 1, state: 'failed', phase: 'failed' },
      { kind: 'demo.beta', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'skipped', phase: 'skipped' },
    ],
    entities: [], entityTotals: [], outcomes: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const statuses = [...page.container.querySelectorAll('[data-testid="fill-run-group-status"]')];
    expect(statuses[0]?.textContent).toBe('Ошибка');
    // An error is filled in and a skip is outlined: the weight of the badge tells the two apart without a colour.
    expect(statuses[0]?.className).toContain('bg-ink');
    expect(statuses[1]?.textContent).toBe('Пропущено');
    expect(statuses[1]?.className).toContain('border-line');
    expect(statuses[1]?.className).not.toContain('bg-ink');
    for (const group of page.container.querySelectorAll('[data-testid="fill-run-group"]')) expect(group.querySelector('[role="progressbar"]')).toBeNull();
  } finally { await page.close(); }
});

test('a refusal of a plugin closure is worded, and the engine sentence with its path and hash stands behind the details', async () => {
  const hash = 'a3f1c9d2b7e45f8061a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708';
  const reason = `the unit disk:demo.alpha raised: src/plugin/snapshot.ts:1: the plugin closure ${hash} is not one a madarch release carries: it needs approval. Until a person approves this hash the plugin runs only as validation (madarch plugin check), publishing nothing`;
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 0, total: 1, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'failed', phase: 'failed', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0, reason, refusal: { code: 'needs-approval' } }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const refusal = page.container.querySelector('[data-testid="fill-run-stop-refusal"]')?.textContent ?? '';
    expect(refusal).toContain('нужно согласие человека');
    // The first line a person reads names no local path and no closure hash.
    expect(refusal).not.toContain(hash);
    expect(refusal).not.toContain('src/plugin/snapshot.ts');
    expect(page.container.querySelector('[data-testid="fill-run-stop-reason"]')).toBeNull();
    // The engine's own sentence is the evidence behind the disclosure, with the hash it names.
    const raw = page.container.querySelector('[data-testid="fill-run-stop-raw"]');
    expect(raw?.textContent).toContain('Собственная фраза ядра');
    expect(raw?.textContent).toContain(hash);
    expect(raw?.textContent).toContain('src/plugin/snapshot.ts:1');
    // «Результат по видам» words the same refusal: the engine's sentence — the local path and the closure hash — never
    // reaches that row in the open (ALX-3448, item 1).
    const cause = page.container.querySelector('[data-testid="fill-run-group-cause"]')?.textContent ?? '';
    expect(cause).toContain('нужно согласие человека');
    expect(cause).not.toContain(hash);
    expect(cause).not.toContain('src/plugin/snapshot.ts');
  } finally { await page.close(); }
});

test('the repeat of a fill leads to the preparation with the run\'s own kinds, not to an empty catalogue', async () => {
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    selected: ['demo.alpha', 'demo.gamma'], order: ['demo.alpha', 'demo.gamma'],
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 2, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'failed', phase: 'failed', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0 }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const retry = page.container.querySelector('[data-testid="fill-run-retry"]') as HTMLElement | null;
    expect(retry).not.toBeNull();
    await act(async () => { retry!.click(); });
    await settle();
    // The preparation opens with the run's own selection checked, and its «Изменить состав» leads to the catalogue with
    // those kinds checked — the selection is never re-picked from an empty catalogue.
    expect(page.opened).toEqual(['/p/prepare?kinds=demo.alpha%2Cdemo.gamma']);
  } finally { await page.close(); }
});

/**
 * A run without public kinds of its own — a CLI run, or an older record with no selection whose order holds only the
 * engine's own `system.*` kinds (ALX-3448, item 3) — has nothing to prepare. The repeat leads to the catalogue where a
 * person picks the kinds, never to `/p/prepare?kinds=`, whose empty state leads nowhere.
 */
test('the repeat of a run with no public kinds leads to the catalogue, never to an empty preparation', async () => {
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    selected: null, order: ['system.product', 'system.problem'],
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 2, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'failed', phase: 'failed', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0 }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const retry = page.container.querySelector('[data-testid="fill-run-retry"]') as HTMLElement | null;
    expect(retry).not.toBeNull();
    await act(async () => { retry!.click(); });
    await settle();
    expect(page.opened).toEqual(['/p/catalogue?select=1']);
  } finally { await page.close(); }
});

/**
 * A selection that is present but empty is as givingless as none: the preparation of no kinds leads nowhere, so the
 * repeat still opens the catalogue (ALX-3448, item 3).
 */
test('the repeat of a run whose selection is empty leads to the catalogue too', async () => {
  runAnswer = {
    ...RUN, state: 'completed_partial', phase: 'partial', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    selected: [], order: [],
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 2, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'failed', phase: 'failed', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0 }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const retry = page.container.querySelector('[data-testid="fill-run-retry"]') as HTMLElement | null;
    expect(retry).not.toBeNull();
    await act(async () => { retry!.click(); });
    await settle();
    expect(page.opened).toEqual(['/p/catalogue?select=1']);
  } finally { await page.close(); }
});

/**
 * A group that already failed, was skipped or was cancelled is settled even while the run itself goes on with another
 * branch (ALX-3448, item 4): it keeps its own badge and draws no live bar for work that ended.
 */
test('a kind that ended badly while the run goes on is settled, with its badge and no live bar', async () => {
  runAnswer = {
    ...RUN,
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 2, state: 'running', phase: 'running' },
      { kind: 'demo.gamma', group: 'docs', plugin: 'agent-fill', done: 0, total: 1, state: 'failed', phase: 'failed' },
    ],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'running', phase: 'running', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'agent-fill:demo.gamma', generation: 1, kind: 'demo.gamma', plugin: 'agent-fill', outcome: 'failed', produced: 0, reason: 'the agent answer is no JSON' }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const groups = [...page.container.querySelectorAll('[data-testid="fill-run-group"]')];
    expect(groups.map((one) => one.getAttribute('data-state'))).toEqual(['working', 'settled']);
    // The live kind keeps its count and bar; the ended one states its phase and draws none.
    expect(groups[0]?.querySelector('[data-testid="fill-run-group-progress"]')).not.toBeNull();
    expect(groups[1]?.querySelector('[data-testid="fill-run-group-progress"]')).toBeNull();
    const status = groups[1]?.querySelector('[data-testid="fill-run-group-status"]');
    expect(status?.textContent).toBe('Ошибка');
  } finally { await page.close(); }
});

/**
 * A code no locale words falls back to the engine's sentence as the page always stated it (ALX-3448, item 2): the page
 * never invents words for a refusal it does not know, and the top answer is the one that states the cause.
 */
test('a refusal code the page does not know keeps the engine sentence it always showed', async () => {
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true, finishedAt: new Date().toISOString(), remainingMs: null,
    selected: ['demo.alpha'], order: ['demo.alpha'],
    groups: [{ kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 0, total: 1, state: 'failed', phase: 'failed' }],
    units: [{ unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'failed', phase: 'failed', generation: 1, attempts: 1 }],
    entities: [], entityTotals: [],
    outcomes: [{ unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'failed', produced: 0, reason: 'a failure this build does not word', refusal: { code: 'future-refusal' } }],
    events: [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-stop-refusal"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="fill-run-stop-reason"]')?.textContent).toContain('a failure this build does not word');
    expect(page.container.querySelector('[data-testid="fill-run-group-cause"]')?.textContent).toContain('a failure this build does not word');
  } finally { await page.close(); }
});

/**
 * A deterministic repeat of the same fill (madarch-repeat-fill-unchanged-words-7wc96): its plugin read the product, found
 * the entities and found them already written, so the page says nothing changed. «Плагин не нашёл ни одной сущности» is
 * the right sentence only for a unit that ended with nothing to write, and the run's own projection separates the two: a
 * unit states the facts it produced where the group's entity counts state what the run wrote.
 */
function repeatRun(outcomes: readonly Record<string, unknown>[]): unknown {
  return {
    ...RUN, state: 'succeeded', phase: 'succeeded', final: true, finishedAt: new Date().toISOString(), remainingMs: 0, publishedUnits: 2, records: 12_164,
    selected: ['demo.alpha', 'demo.gamma'], order: ['disk'],
    groups: [
      { kind: 'demo.alpha', group: 'code', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
      { kind: 'demo.gamma', group: 'docs', plugin: 'disk', done: 1, total: 1, state: 'published', phase: 'done' },
    ],
    units: [
      { unitId: 'disk:demo.alpha', stage: 'disk:demo.alpha', scope: 'file', status: 'published', phase: 'done', generation: 1, attempts: 1 },
      { unitId: 'disk:demo.gamma', stage: 'disk:demo.gamma', scope: 'scenario', status: 'published', phase: 'done', generation: 1, attempts: 1 },
    ],
    entities: [{ plugin: 'disk', kind: 'demo.alpha', created: 0, updated: 0 }, { plugin: 'disk', kind: 'demo.gamma', created: 0, updated: 0 }],
    entityTotals: [{ kind: 'demo.alpha', created: 0, updated: 0 }, { kind: 'demo.gamma', created: 0, updated: 0 }],
    outcomes,
  };
}

test('a repeat fill whose plugin found the entities already written says nothing changed', async () => {
  runAnswer = repeatRun([
    { unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'completed', produced: 12_000 },
    { unitId: 'disk:demo.gamma', generation: 1, kind: 'demo.gamma', plugin: 'disk', outcome: 'completed', produced: 164 },
  ]);
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не изменено: всё уже было записано');
    const rows = [...page.container.querySelectorAll('[data-testid="fill-run-group-result"]')].map((row) => row.textContent ?? '');
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toBe('Ничего не изменено: всё уже было записано');
    expect(page.container.textContent).not.toContain('не нашёл ни одной сущности');
  } finally { await page.close(); }
});

test('a repeat fill whose unit found nothing still says the plugin found nothing', async () => {
  runAnswer = repeatRun([
    { unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'empty', produced: 0 },
    { unitId: 'disk:demo.gamma', generation: 1, kind: 'demo.gamma', plugin: 'disk', outcome: 'empty', produced: 0 },
  ]);
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не создано: плагин не нашёл ни одной сущности');
    const rows = [...page.container.querySelectorAll('[data-testid="fill-run-group-result"]')].map((row) => row.textContent ?? '');
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).toBe('Ничего не создано: плагин не нашёл ни одной сущности');
  } finally { await page.close(); }
});

/**
 * A mixed repeat (the review of ALX-3478, finding 4): one unit found its entities already written, the other found nothing
 * to write at all, and neither wrote anything. The rows are each unit's own truth, and the title cannot contradict them: a
 * run that changed nothing says so, and only a run whose every unit found nothing says the plugin found none.
 */
test('a repeat fill that mixes both empty answers keeps its title honest', async () => {
  runAnswer = repeatRun([
    { unitId: 'disk:demo.alpha', generation: 1, kind: 'demo.alpha', plugin: 'disk', outcome: 'completed', produced: 12_000 },
    { unitId: 'disk:demo.gamma', generation: 1, kind: 'demo.gamma', plugin: 'disk', outcome: 'empty', produced: 0 },
  ]);
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    // Nothing was created or updated, and one unit found what it read: the run states that nothing changed.
    expect(page.container.querySelector('[data-testid="fill-run-result-title"]')?.textContent).toBe('Ничего не изменено: всё уже было записано');
    const rows = [...page.container.querySelectorAll('[data-testid="fill-run-group-result"]')].map((row) => row.textContent ?? '');
    expect(rows).toEqual(['Ничего не изменено: всё уже было записано', 'Ничего не создано: плагин не нашёл ни одной сущности']);
  } finally { await page.close(); }
});

test.each([
  { language: 'ru', recorded: true, sentence: 'Нет обязательного родителя вида «Parent».' },
  { language: 'ru', recorded: false, sentence: 'Нет обязательного родителя вида «Parent».' },
  { language: 'en', recorded: true, sentence: 'The required parent of kind Parent is missing.' },
  { language: 'en', recorded: false, sentence: 'The required parent of kind Parent is missing.' },
] as const)('the $language run summary names the missing parent with a recorded producer ($recorded)', async ({ language, recorded, sentence }) => {
  await setWikiLanguage(language);
  const completion = { unitId: 'plugin-turns/index:Parent', generation: 1, kind: 'Parent', plugin: 'index', outcome: 'empty' as const, end: 'complete' as const, produced: 0 };
  runAnswer = {
    ...RUN, state: 'failed', phase: 'failed', final: true,
    units: [{
      unitId: 'plugin-turns/index:Child', stage: 'plugin-turns', scope: 'Child', status: 'blocked', phase: 'waiting', generation: 1, attempts: 0,
      wait: { cause: 'missing-parent', parentKind: 'Parent', ...(recorded ? { unitId: completion.unitId, generation: 1, completion } : {}) },
    }],
    outcomes: recorded ? [completion] : [],
  };
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' }, NAVIGATION, { language });
  try {
    expect(page.container.querySelector('[data-testid="fill-run-stop"]')?.textContent).toContain(sentence);
  } finally { await page.close(); }
});

test('the run uses ordered projected steps, with independent state, changes and open questions', async () => {
  const step = {
    stage: 'plugin-turns', kind: 'demo.alpha', plugin: 'disk', executorType: 'plugin', generation: 1,
    dependsOn: [], addedCheck: null, outcome: null, reuse: null, attempt: 1, attemptLimit: 3,
    attemptReason: null, wait: null, changes: { availability: 'unavailable', created: [], updated: [], retired: [] },
  };
  const change = { kind: 'demo.alpha', vertexUid: 'past/id', journal: { runId: 'fill-run-1', unitId: 'old', generation: 1, operationUid: 'op', assertionUid: 'assertion' } };
  const snapshot = {
    ...RUN,
    planningClosed: false, runnableCount: 0,
    stepCounters: { total: 4, pending: 0, ready: 0, waiting: 1, running: 2, settled: 1 },
    steps: [
      { ...step, stepKey: 'check', order: 3, unitId: 'check', state: 'waiting', dependsOn: ['a'],
        addedCheck: { bySteps: ['a', 'b'], reason: 'A fresh source must be checked' }, questions: [{ id: 'q', quote: 'Which source?', address: '/e/question/q' }] },
      { ...step, stepKey: 'past', order: 2, unitId: 'past', state: 'settled', outcome: 'completed', executorType: 'agent',
        submissionHistory: [
          { generation: 1, confirmationOrder: 1, factId: 'f2', index: 1, list: 'vertices', status: 'rejected' },
          { generation: 1, confirmationOrder: 3, factId: 'f2', index: 0, list: 'vertices', status: 'accepted' },
        ],
        changes: { availability: 'complete', counts: { created: 0, updated: 0, retired: 2 }, items: [{ type: 'retired', change }], nextCursor: 'next-past' } },
      { ...step, stepKey: 'b', order: 1, unitId: 'b', plugin: 'indexer', state: 'running' },
      { ...step, stepKey: 'a', order: 0, unitId: 'a', state: 'running' },
    ],
  };
  runAnswer = snapshot;
  const page = await render([section('run', 'run', { runVariable: 'run' })], { run: 'fill-run-1' });
  try {
    const rows = [...page.container.querySelectorAll('[data-step-key]')];
    expect(rows.map(row => row.getAttribute('data-step-key'))).toEqual(['a', 'b', 'past', 'check']);
    expect(rows.filter(row => row.getAttribute('data-state') === 'running')).toHaveLength(2);
    expect(rows[3]?.textContent).toContain('Ждёт: Файлы · disk');
    expect(rows[3]?.textContent).toContain('A fresh source must be checked');
    expect(rows[3]?.textContent).toContain('indexer');
    expect(rows[2]?.querySelector('a')?.getAttribute('href')).toBe('/e/demo.alpha/past%2Fid?view=journal&run=fill-run-1');
    expect(page.container.querySelectorAll('a[href="/e/question/q"]')).toHaveLength(2);
    expect(page.container.querySelector('[role="progressbar"][aria-valuenow]')).toBeNull();

    const submissionRows = rows[2]!.querySelectorAll('[data-testid="fill-step-submissions"] li');
    expect([...submissionRows].map(row => row.textContent?.trim())).toEqual(['f2 Отклонено', 'f2 Принято']);

    const disclosure = rows[2]!.querySelector('details')!;
    disclosure.open = true;
    const summary = disclosure.querySelector('summary')!;
    summary.focus();
    page.container.scrollTop = 80;
    runAnswer = { ...snapshot, stepCounters: { ...snapshot.stepCounters, total: 5, running: 1, settled: 2 }, steps: [
      { ...step, stepKey: 'appended', order: 4, unitId: 'appended', state: 'ready' },
      ...snapshot.steps.slice().reverse().map(one => one.stepKey !== 'a' ? one : {
        ...one, state: 'settled', outcome: 'unchanged',
        changes: { availability: 'complete', counts: { created: 0, updated: 0, retired: 0 }, items: [] },
      }),
    ] };
    await act(async () => { page.container.querySelector<HTMLButtonElement>('[data-testid="run-pause"]')!.click(); });
    await settle();
    expect([...page.container.querySelectorAll('[data-step-key]')].map(row => row.getAttribute('data-step-key'))).toEqual(['a', 'b', 'past', 'check', 'appended']);
    expect(page.container.querySelector('[data-step-key="past"] details')).toBe(disclosure);
    expect(disclosure.open).toBe(true);
    expect(document.activeElement).toBe(summary);
    expect(page.container.scrollTop).toBe(80);
    expect(page.container.querySelector('[data-step-key="a"]')?.textContent).toContain('Записано изменений: 0');
    expect(requests.some(request => (request.body as { query?: string } | null)?.query?.includes('fillStepChanges'))).toBe(false);
    const loadMore = disclosure.querySelector<HTMLButtonElement>('button')!;
    await act(async () => { loadMore.click(); });
    expect(disclosure.querySelector('a[href="/e/demo.alpha/another%2Fpast?view=journal&run=fill-run-1"]')).not.toBeNull();
    expect(disclosure.querySelectorAll('a')).toHaveLength(2);
    expect(disclosure.querySelector('button')).toBeNull();
  } finally { await page.close(); }
});
