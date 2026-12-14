/**
 * The sign-in screen's entry: one root element, rendered into login.html's root. The screen
 * itself lives in login-screen.tsx, free of side effects, so a test can render it on its own.
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/index.css';
import { i18n } from './i18n.js';
import { SignIn, nextPath } from './login-screen.js';

const root = document.getElementById('root');
if (root === null) throw new Error('login.html holds no root element');
const code = new URLSearchParams(location.hash.slice(1)).get('code');
const next = nextPath(location.pathname, location.search);
if (code !== null) history.replaceState(null, '', location.pathname + location.search);
document.documentElement.lang = i18n.resolvedLanguage ?? 'en';
createRoot(root).render(<StrictMode><SignIn code={code} next={next} /></StrictMode>);
