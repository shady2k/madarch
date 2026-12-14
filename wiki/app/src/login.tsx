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

function SignIn({ code }: { readonly code: string | null }) {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function confirm() {
    if (code === null || pending) return;
    setPending(true);
    setFailed(false);
    try {
      const response = await withSpan('net.fetch', { 'http.method': 'POST', 'http.url': '/api/login' }, () => fetch('/api/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code }),
        redirect: 'error',
      }));
      if (!response.ok) throw new Error('Sign-in refused');
      window.location.replace('/');
    } catch {
      setFailed(true);
      setPending(false);
    }
  }

  return <ShellError>
    <ShellContent>
      <Card>
        <CardHeader>
          <CardTitle>{t('signIn.title')}</CardTitle>
          <CardDescription>{t(code === null ? 'signIn.needLink' : 'signIn.confirm')}</CardDescription>
        </CardHeader>
        {code !== null && <CardContent>
          <Stack gap={2}>
            {failed && <Alert variant="warning">{t('signIn.failed')}</Alert>}
            <Button disabled={pending} disabledReason={t('signIn.pending')} onClick={() => void confirm()}>{t('signIn.button')}</Button>
          </Stack>
        </CardContent>}
      </Card>
    </ShellContent>
  </ShellError>;
}

const root = document.getElementById('root');
if (root === null) throw new Error('login.html holds no root element');
const code = new URLSearchParams(location.hash.slice(1)).get('code');
if (location.hash !== '') history.replaceState(null, '', location.pathname);
document.documentElement.lang = i18n.resolvedLanguage ?? 'en';
createRoot(root).render(<StrictMode><SignIn code={code} /></StrictMode>);
