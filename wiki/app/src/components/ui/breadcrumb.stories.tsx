import type { Meta, StoryObj } from '@storybook/react-vite';
import { PageBreadcrumb } from './breadcrumb.js';

const meta = {
  title: 'v4/Breadcrumb',
  component: PageBreadcrumb,
  argTypes: {
    label: { control: 'text' },
  },
} satisfies Meta<typeof PageBreadcrumb>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    label: 'Breadcrumb',
    items: [{ label: 'Tables', href: '#tables' }, { label: 'public.orders' }],
  },
};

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

export const NestedTrail: Story = {
  args: {
    label: 'Breadcrumb',
    items: [
      { label: 'Tables', href: '/p/catalogue' },
      { label: 'madarch', href: '/e/a.database/1' },
      { label: 'orders', href: '#orders' },
      { label: 'primary key' },
    ],
  },
};
