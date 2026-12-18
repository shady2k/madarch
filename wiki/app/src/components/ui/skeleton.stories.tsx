import type { Meta, StoryObj } from '@storybook/react-vite';
import { Skeleton } from './skeleton.js';

const meta = {
  title: 'v4/Skeleton',
  component: Skeleton,
  argTypes: {
    shape: { control: 'select', options:['heading', 'title', 'row', 'line', 'short-line', 'label', 'wide-block', 'panel', 'short-row', 'medium-block'] },
  },
} satisfies Meta<typeof Skeleton>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { shape: 'title' } };

export const Shapes: Story = {
  render: () => (
    <div style={{ display: 'grid', gap: 12, maxWidth: 520 }}>
      <Skeleton shape="title" />
      <Skeleton shape="line" />
      <Skeleton shape="short-line" />
      <Skeleton shape="panel" />
    </div>
  ),
};
