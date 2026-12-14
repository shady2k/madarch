import { StrictMode, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { useTranslation } from 'react-i18next';
import { Alert } from './components/ui/alert.js';
import { Button } from './components/ui/button.js';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from './components/ui/card.js';
import { ShellError, ShellContent } from './components/ui/shell.js';
import { Stack } from './components/ui/typography.js';
import { i18n } from './i18n.js';
import './styles/index.css';
import { withSpan } from './trace.js';
import { localSignInEnabled } from '../../../src/local-sign-in.js';

/** The local path the sign-in returns to: the page that asked for a session, never another site. */
export function nextPath(pathname: string, search: string): string {
  const path = pathname + search;
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return '/';
  if (path === '/login' || path.startsWith('/login?') || path.startsWith('/login#')) return '/';
  return path;
}

/**
 * The sign-in screen. A one-time code in the URL is confirmed as before. Without one, the local
 * installation signs the person in with a single press — no link to paste (the local identity is
 * the machine's own, decision 0031) — and returns them to the page that asked for a session.
 */
export function SignIn({ code, next }: { readonly code: string | null; readonly next: string }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const local = code === null && localSignInEnabled();

  async function send(path: string, body: unknown, target: string) {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try {
      const response = await withSpan('net.fetch', { 'http.method': 'POST', 'http.url': path }, () => fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        redirect: 'error',
      }));
      if (!response.ok) throw new Error('Sign-in refused');
      window.location.replace(target);
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  const action = code !== null ? () => void send('/api/login', { code }, '/')
    : local ? () => void send('/api/auth/local', {}, next)
      : undefined;

  return <ShellError>
    <ShellContent>
      <Card>
        <CardHeader>
          <CardTitle>{t('signIn.title')}</CardTitle>
          <CardDescription>{code !== null ? t('signIn.confirm') : local ? t('signIn.local') : t('signIn.needLink')}</CardDescription>
        </CardHeader>
        {action !== undefined && <CardContent>
          <Stack gap={2}>
            {failed && <Alert variant="warning">{code !== null ? t('signIn.failed') : t('signIn.localFailed')}</Alert>}
            <Button variant="default" size="default" disabled={pending} disabledReason={t('signIn.pending')} onClick={action}>{t('signIn.button')}</Button>
          </Stack>
        </CardContent>}
      </Card>
    </ShellContent>
  </ShellError>;
}

const root = document.getElementById('root');
if (root === null) throw new Error('login.html holds no root element');
const code = new URLSearchParams(location.hash.slice(1)).get('code');
const next = nextPath(location.pathname, location.search);
if (location.hash !== '') history.replaceState(null, '', location.pathname);
document.documentElement.lang = i18n.resolvedLanguage ?? 'en';
createRoot(root).render(<StrictMode><SignIn code={code} next={next} /></StrictMode>);
