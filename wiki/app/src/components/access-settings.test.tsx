import { afterAll, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

GlobalRegistrator.register({ url: 'http://localhost/products/example/settings' });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { setWikiLanguage } = await import('../i18n.js');
const { AccessSettings } = await import('./access-settings.js');

beforeAll(async () => { await setWikiLanguage('en'); });
afterAll(() => { GlobalRegistrator.unregister(); });

test('Access settings submits the edited pairing grant and keeps manual token creation visible', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const originalFetch = globalThis.fetch;
  const expiry = new Date(Date.now() + 60_000).toISOString();
  const pending = {
    id: 'request-id', proposedName: 'Proposed label',
    proposal: { product: 'example', actions: ['read'], kinds: ['note'], expiresAt: expiry },
  };
  const decisions: unknown[] = [];
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input.endsWith('/api/access-tokens')) return Response.json({ data: [], catalogueKinds: ['note'] });
    if (input.endsWith('/api/pairing-requests')) return Response.json({ data: decisions.length === 0 ? [pending] : [] });
    if (input.endsWith('/api/pairing-requests/request-id') && init?.method === 'POST') {
      decisions.push(JSON.parse(String(init.body)));
      return Response.json({ id: pending.id });
    }
    throw new Error('Unexpected access settings request.');
  }) as typeof fetch;
  try {
    await act(async () => { root.render(<AccessSettings base="/products/example" />); });
    expect(container.textContent).toContain('Client Proposed label wants to connect');
    expect(container.textContent).toContain('Requested product: example');
    const name = [...container.querySelectorAll('input')].find(input => input.value === 'Proposed label')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(name), 'value')!.set!.call(name, 'Approved label');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const approve = [...container.querySelectorAll('button')].find(button => button.textContent === 'Approve')!;
    expect(approve.disabled).toBe(false);
    await act(async () => { approve.click(); });
    expect(decisions).toEqual([{
      name: 'Approved label', productScope: 'current', actions: ['read'], kinds: ['note'], expiresAt: expiry,
    }]);
    expect(container.textContent).not.toContain('Client Proposed label wants to connect');
    expect(container.textContent).toContain('Create token');
    expect(container.textContent).not.toMatch(/md[dp]_/u);
  } finally {
    globalThis.fetch = originalFetch;
    await act(async () => { root.unmount(); });
    container.remove();
  }
});
