import type { Meta, StoryObj } from '@storybook/react-vite';
import { Input } from './input.js';

const meta = {
  title: 'v4/Input',
  component: Input,
  args: {
    placeholder: 'Search entities',
    'aria-label': 'Search entities',
  },
  argTypes: {
    type: { control: 'select', options:['text', 'search', 'email', 'password', 'number', 'url', 'tel'] },
    shellSearch: { control: 'boolean' },
    placeholder: { control: 'text' },
    defaultValue: { control: 'text' },
    disabled: { control: 'boolean' },
    readOnly: { control: 'boolean' },
    'aria-invalid': { control: 'boolean' },
  },
} satisfies Meta<typeof Input>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { type: 'text', shellSearch: false, defaultValue: 'orders', disabled: false, readOnly: false, 'aria-invalid': false },
  render: (args) => <Input key={String(args.defaultValue)} {...args} />,
};

export const States: Story = {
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
