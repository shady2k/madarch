import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
GlobalRegistrator.register({ url: 'http://localhost/' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { TableSection } = await import('./components/table.js');
await import('./i18n.js');
afterAll(() => { GlobalRegistrator.unregister(); });

test('a catalogue qualifies the entity in its first text column', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const context = {
    section: { id: 'records', component: 'table', on: 'root', replace: false, line: 1, alias: 's_records', params: {
      path: 'instances', columns: [{ label: { en: 'Column' }, path: 'node.label', qualifyByTrail: true }],
    } },
    data: { instances: { edges: [{ node: { id: '1', kind: 'example.field', label: 'id', trail: [{ label: 'orders' }] } }], totalCount: 1, pageInfo: { hasNextPage: false } } },
    language: 'en', base: '', busy: false, variables: {}, open: () => undefined, reload: () => undefined,
    renderSection: () => null, product: null, navigation: null, pageName: null,
  } as unknown as Parameters<typeof TableSection>[0]['context'];
  try {
    await act(async () => { root.render(createElement(TableSection, { context })); });
    expect(container.querySelector('tbody a')?.textContent).toBe('orders.id');
  } finally { await act(async () => { root.unmount(); }); container.remove(); }
});
