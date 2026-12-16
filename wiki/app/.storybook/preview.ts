import { createElement } from 'react';
import type { Decorator, Preview } from '@storybook/react-vite';
import { TooltipProvider } from '../src/components/ui/tooltip.js';
import '../src/styles/index.css';

/**
 * The kit's stories load the same stylesheet as the app (fonts.css, tokens.css
 * and index.css) and carry a theme switch so every story can be read in both
 * Archival Stone (light) and Warm Obsidian (dark). The switch pins
 * `data-theme` on the document root, which the tokens honour beside the
 * system's `prefers-color-scheme`.
 */
const withTheme: Decorator = (Story, context) => {
  const theme = context.globals['theme'];
  if (typeof document !== 'undefined') {
    if (theme === 'dark' || theme === 'light') document.documentElement.dataset['theme'] = theme;
    else delete document.documentElement.dataset['theme'];
  }
  return createElement(
    'div',
    {
      style: {
        minHeight: '100vh',
        padding: '24px',
        background: 'var(--bg-ground)',
        color: 'var(--text)',
      },
    },
    createElement(TooltipProvider, { children: createElement(Story) }),
  );
};

const preview: Preview = {
  initialGlobals: { theme: 'light' },
  globalTypes: {
    theme: {
      name: 'Theme',
      description: 'Archival Stone (light) or Warm Obsidian (dark)',
      toolbar: {
        icon: 'mirror',
        items: [
          { value: 'light', title: 'Archival Stone (light)' },
          { value: 'dark', title: 'Warm Obsidian (dark)' },
        ],
        dynamicTitle: true,
      },
    },
  },
  decorators: [withTheme],
  parameters: {
    layout: 'fullscreen',
  },
};

export default preview;
