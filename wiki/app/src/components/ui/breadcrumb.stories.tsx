import type { Meta, StoryObj } from '@storybook/react-vite';
import { PageBreadcrumb } from './breadcrumb.js';

const meta = {
  title: 'v4/Breadcrumb',
  component: PageBreadcrumb,
} satisfies Meta<typeof PageBreadcrumb>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PageTrail: Story = {
  args: {
    label: 'Breadcrumb',
    items: [
      { label: 'Tables', href: '/p/catalogue' },
      { label: 'madarch', href: '/e/a.database/1' },
      { label: 'public.orders' },
    ],
  },
};

export const WithAction: Story = {
  args: {
    label: 'Breadcrumb',
    items: [
      { label: 'Tables', href: '/p/catalogue' },
      { label: 'madarch', href: '/e/a.database/1' },
      { label: 'orders', onClick: () => undefined },
      { label: 'primary key' },
    ],
  },
};
