/**
 * The sign-in screen (decision 0031, amendment of 2026-12-14): the local installation signs the
 * person in with one press and returns them to the page that asked for a session; a one-time code
 * in the URL still confirms as before. The responses here are stubbed.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';

const actEnvironment = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
const previousActEnvironment = actEnvironment.IS_REACT_ACT_ENVIRONMENT;
let act!: typeof import('react').act;
let createElement!: typeof import('react').createElement;
let createRoot!: typeof import('react-dom/client').createRoot;
let i18n!: typeof import('./i18n.js').i18n;
let SignIn!: typeof import('./login-screen.js').SignIn;
let nextPath!: typeof import('./login-screen.js').nextPath;

beforeAll(async () => {
  GlobalRegistrator.register({ url: 'http://localhost/login' });
  actEnvironment.IS_REACT_ACT_ENVIRONMENT = true;
  document.body.innerHTML = '<div id="root"></div>';
  ({ act, createElement } = await import('react'));
  ({ createRoot } = await import('react-dom/client'));
  ({ i18n } = await import('./i18n.js'));
  await i18n.changeLanguage('en');
  ({ SignIn, nextPath } = await import('./login-screen.js'));
});

afterAll(() => {
  GlobalRegistrator.unregister();
  if (previousActEnvironment === undefined) delete actEnvironment.IS_REACT_ACT_ENVIRONMENT;
  else actEnvironment.IS_REACT_ACT_ENVIRONMENT = previousActEnvironment;
});

const entryFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = entryFetch; });

type Sent = { readonly url: string; readonly method: string | undefined; readonly body: unknown };

function stubFetch(status: number, sent: Sent[]): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    sent.push({ url: String(input), method: init?.method, body: JSON.parse(String(init?.body)) as unknown });
    return new Response(null, { status });
  }) as unknown as typeof fetch;
}

async function press(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
    await new Promise(resolve => setTimeout(resolve, 0));
  });
}

async function renderSignIn(props: { readonly code: string | null; readonly next: string }) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => { root.render(createElement(SignIn, props)); });
  return { container, close: async () => { await act(async () => { root.unmount(); }); container.remove(); } };
}

test('nextPath keeps the page that asked for a session and never returns to /login or another site', () => {
  expect(nextPath('/products/example/tasks', '?view=records')).toBe('/products/example/tasks?view=records');
  expect(nextPath('/', '')).toBe('/');
  expect(nextPath('/login', '')).toBe('/');
  expect(nextPath('/login', '?product=private')).toBe('/');
  expect(nextPath('//elsewhere.example/', '')).toBe('/');
  expect(nextPath('relative', '')).toBe('/');
  expect(nextPath('/\\elsewhere.example/', '')).toBe('/');
});

test('the local mode offers one press to sign in and sends it to /api/auth/local', async () => {
  const sent: Sent[] = [];
  stubFetch(204, sent);
  const view = await renderSignIn({ code: null, next: '/products/example/tasks' });
  try {
    expect(view.container.textContent).toContain('Sign in to Madarch');
    expect(view.container.textContent).toContain('Sign in to this Madarch copy on this browser.');
    expect(view.container.textContent).not.toContain('madarch login');
    const button = view.container.querySelector('button')!;
    expect(button.textContent).toBe('Sign in');
    await press(button);
    expect(sent).toEqual([{ url: '/api/auth/local', method: 'POST', body: {} }]);
    expect(window.location.pathname).toBe('/products/example/tasks');
  } finally {
    await view.close();
  }
});

test('a refused local sign-in shows the retry message and keeps the button available', async () => {
  const sent: Sent[] = [];
  stubFetch(403, sent);
  const view = await renderSignIn({ code: null, next: '/products/example/' });
  try {
    const before = window.location.pathname;
    await press(view.container.querySelector('button')!);
    expect(view.container.textContent).toContain('Sign-in failed. Try again.');
    expect(view.container.querySelector('button')!.disabled).toBe(false);
    expect(window.location.pathname).toBe(before);
  } finally {
    await view.close();
  }
});

test('a one-time code in the URL still confirms through /api/login', async () => {
  const sent: Sent[] = [];
  stubFetch(204, sent);
  const view = await renderSignIn({ code: 'one-time-code', next: '/' });
  try {
    expect(view.container.textContent).toContain('Confirm sign-in on this browser.');
    await press(view.container.querySelector('button')!);
    expect(sent).toEqual([{ url: '/api/login', method: 'POST', body: { code: 'one-time-code' } }]);
    expect(window.location.pathname).toBe('/');
  } finally {
    await view.close();
  }
});
