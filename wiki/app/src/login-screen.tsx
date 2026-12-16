import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, AlertDescription } from './components/ui/alert.js';
import { Button } from './components/ui/button.js';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from './components/ui/card.js';
import { ShellError, ShellContent } from './components/ui/shell.js';
import { Form, Stack } from './components/ui/typography.js';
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
export function SignIn({ code, next, navigate = target => { window.location.replace(target); } }: {
  readonly code: string | null;
  readonly next: string;
  /** Where a confirmed sign-in goes: the browser's own address bar unless a story keeps the reader in its frame. */
  readonly navigate?: (target: string) => void;
}) {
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
      navigate(target);
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  const action = code !== null ? () => void send('/api/login', { code }, '/')
    : local ? () => void send('/api/auth/local', {}, next)
      : undefined;

  return <ShellError gate>
    <ShellContent>
      <Card>
        <CardHeader>
          <CardTitle>{t('signIn.title')}</CardTitle>
          <CardDescription>{code !== null ? t('signIn.confirm') : local ? t('signIn.local') : t('signIn.needLink')}</CardDescription>
        </CardHeader>
        {action !== undefined && <CardContent>
          <Form aria-busy={pending || undefined} onSubmit={(event) => { event.preventDefault(); action(); }}>
            <Stack grid gap={3}>
              {failed && <Alert variant="problem"><AlertDescription>{code !== null ? t('signIn.failed') : t('signIn.localFailed')}</AlertDescription></Alert>}
              <Button type="submit" variant="default" size="default" fit disabled={pending} disabledReason={t('signIn.pending')}>{t('signIn.button')}</Button>
            </Stack>
          </Form>
        </CardContent>}
      </Card>
    </ShellContent>
  </ShellError>;
}
