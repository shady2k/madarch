import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { composePage, type Bootstrap } from '../../../../src/page-contract/index.js';
import type { SectionContext } from './types.js';

GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { setWikiLanguage } = await import('../i18n.js');
const { AgentJournalSection } = await import('./agent-journal.js');

afterAll(() => { GlobalRegistrator.unregister(); });

test('the journal composes one graph request, preserving an empty run choice', () => {
  const bootstrap: Bootstrap = {
    structureRevision: 'fixture', home: null, catalogueTemplate: 'catalogue', templates: [],
    ownTemplates: [], recordTemplates: [], roles: [], roleLeads: [],
  };
  const page = composePage(bootstrap, { kind: 'demo.page', id: 'page-id', view: 'journal', params: { run: '' } });
  expect(page.findings).toEqual([]);
  expect(page.variables).toEqual({ id: 'page-id', run: '' });
  expect(page.operation).toContain('pageJournal(id: $id, lang: $lang, run: $run)');
  expect(page.sections.map(section => section.component)).toEqual(['header', 'agent-journal']);
});

test('the journal keeps successive calls together, labels omitted records and shows questions and answers', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const opened: string[] = [];
  const entity = { kind: 'demo.page', id: 'page-id' };
  const context: SectionContext = {
    section: { id: 'journal', alias: 's_journal', component: 'agent-journal', params: {}, on: 'root', replace: false, line: 1 },
    base: '/products/demo', language: 'en', busy: false, variables: {}, reload: () => {},
    open: address => { opened.push(address); }, renderSection: () => null, product: null, pageName: null, navigation: null,
    data: {
      runs: ['run-latest', 'run-earlier'], selectedRun: 'run-latest',
      attempts: [{ unit: 'Page fill', id: 'attempt', number: 1, dropped: 5, entries: [
        { position: 0, kind: 'plan-step', label: 'Read graph', state: 'in_progress' },
        { position: 1, kind: 'tool-call', tool: 'read_file', state: 'completed', path: 'src/one.ts' },
        { position: 2, kind: 'tool-call', tool: 'read_file', state: 'completed', path: null },
        { position: 3, kind: 'tool-call', tool: 'submit_result', state: 'completed', path: null },
        { position: 4, kind: 'tool-call', tool: 'read_file', state: 'failed', path: null },
      ], changes: [{ id: 'change', field: 'description', relation: null, language: 'en', operation: 'ASSERT', before: 'Original', after: 'Updated' }] }],
      questions: [
        { id: 'question-1', kind: 'question', text: 'What changed?', response: 'The description.', answerAuthor: { label: 'The editor' } },
        { id: 'question-2', kind: 'question', text: 'Does this still apply?', response: null, answerAuthor: null },
      ],
    },
  };
  try {
    await setWikiLanguage('en');
    await act(async () => { root.render(<AgentJournalSection context={context} entity={entity} />); });
    expect([...host.querySelectorAll('summary')].map(item => item.textContent?.trim())).toEqual(['Run run-latest', 'read_file (2 calls)']);
    expect(host.querySelector('details[data-journal="picker"] ul')?.querySelectorAll('a')).toHaveLength(3);
    expect(host.querySelector('[role="status"]')?.textContent).toContain('5 journal records');
    expect(host.querySelector('ol')?.textContent).toContain('Read graph');
    expect(host.textContent).toContain('Path unavailable');
    expect(host.querySelector('table')?.textContent).toContain('OriginalUpdated');
    expect(host.querySelector('[data-testid="journal-questions"]')?.textContent).toContain('Answered by The editor');
    expect(host.querySelector('[data-testid="journal-questions"]')?.textContent).toContain('Does this still apply?Open');
    const run = [...host.querySelectorAll('a')].find(link => link.textContent === 'run-earlier')!;
    run.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    expect(opened).toEqual(['/products/demo/e/demo.page/page-id?view=journal&run=run-earlier']);
  } finally {
    await act(async () => { root.unmount(); });
    host.remove();
  }
});
