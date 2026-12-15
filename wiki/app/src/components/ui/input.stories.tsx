import type { Meta, StoryObj } from '@storybook/react-vite';
import { Input } from './input.js';

const meta = {
  title: 'v4/Input',
  component: Input,
  args: {
    placeholder: 'Search entities',
    'aria-label': 'Search entities',
  },
} satisfies Meta<typeof Input>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <div className="grid w-80 gap-3">
      <Input {...args} />
      <Input {...args} defaultValue="orders" />
      <Input {...args} disabled defaultValue="Disabled value" />
      <Input {...args} aria-invalid="true" aria-label="Invalid field" defaultValue="invalid" />
    </div>
  ),
};

export const Search: Story = {
  render: (args) => (
    <div className="grid w-96 gap-3 rounded-[var(--radius-card)] bg-[var(--bg-chrome)] p-3">
      <Input {...args} type="search" shellSearch placeholder="Search the graph" />
      <Input {...args} type="search" placeholder="Filter sources" />
    </div>
  ),
};
