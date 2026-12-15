import type { Meta, StoryObj } from '@storybook/react-vite';
import { Badge } from './badge.js';

const meta = {
  title: 'v4/Badge',
  component: Badge,
  args: {
    children: 'Active',
  },
} satisfies Meta<typeof Badge>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Variants: Story = {
  render: (args) => (
    <div className="flex flex-wrap items-center gap-3">
      <Badge {...args} variant="outline">Outline</Badge>
      <Badge {...args} variant="solid">Solid</Badge>
      <Badge {...args} status>Status</Badge>
    </div>
  ),
};
