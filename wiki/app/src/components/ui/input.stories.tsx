import type { Meta, StoryObj } from '@storybook/react-vite';
import { Input } from './input.js';

const meta = {
  title: 'v4/Input',
  component: Input,
  args: {
    placeholder: 'Search entities',
  },
} satisfies Meta<typeof Input>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <div className="grid w-80 gap-3">
      <Input {...args} />
      <Input {...args} defaultValue="orders" />
      <Input {...args} disabled />
    </div>
  ),
};
