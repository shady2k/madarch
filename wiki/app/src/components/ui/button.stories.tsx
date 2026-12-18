import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChevronLeftIcon, SearchIcon } from 'lucide-react';
import { Button } from './button.js';

const meta = {
  title: 'v4/Button',
  component: Button,
  args: {
    children: 'Run fill',
    variant: 'default',
    size: 'default',
  },
  argTypes: {
    children: { control: 'text' },
    fit: { control: 'boolean' },
    disabled: { control: 'boolean' },
    disabledReason: { control: 'text' },
    variant: { control: 'select', options: ['default', 'outline', 'ghost', 'link'] },
    size: { control: 'select', options: ['default', 'sm', 'content', 'icon', 'icon-sm'] },
  },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { disabled: false, disabledReason: 'This control is disabled', fit: false } };

export const Variants: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="default" size="default">Primary</Button>
      <Button variant="outline" size="default">Secondary</Button>
      <Button variant="ghost" size="default">Ghost</Button>
      <Button variant="link" size="default">Link</Button>
    </div>
  ),
};

export const Sizes: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="default" size="default">Default · 28</Button>
      <Button variant="outline" size="sm">Small · 28</Button>
      <Button variant="ghost" size="icon" aria-label="Search"><SearchIcon aria-hidden="true" size={16} /></Button>
      <Button variant="outline" size="icon" aria-label="Back"><ChevronLeftIcon aria-hidden="true" size={16} /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Search mini"><SearchIcon aria-hidden="true" size={14} /></Button>
    </div>
  ),
};

export const States: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-3">
      <Button variant="default" size="default">Primary</Button>
      <Button variant="default" size="default" disabled disabledReason="This control is disabled">Unavailable</Button>
      <Button variant="outline" size="default" disabled disabledReason="This control is disabled">Secondary</Button>
      <Button variant="ghost" size="icon-sm" aria-label="Next page" disabled disabledReason="Loading…"><ChevronLeftIcon aria-hidden="true" size={14} /></Button>
    </div>
  ),
};

export const Disabled: Story = {
  args: {
    disabled: true,
    disabledReason: 'This control is disabled',
    children: 'Unavailable',
  },
};
