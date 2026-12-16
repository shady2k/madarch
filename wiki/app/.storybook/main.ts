import type { StorybookConfig } from '@storybook/react-vite';

/**
 * Storybook for the wiki's UI kit (v4 · Madarch). The Vite app config
 * (`wiki/app/vite.config.ts`) is merged by the react-vite framework, so the
 * `@` alias, Tailwind v4 and the font/style pipeline match the product.
 */
const config: StorybookConfig = {
  stories: ['../src/**/*.stories.@(ts|tsx)'],
  addons: [],
  framework: {
    name: '@storybook/react-vite',
    options: {},
  },
  docs: {
    autodocs: false,
  },
};

export default config;
