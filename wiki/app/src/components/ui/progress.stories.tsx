import type { Meta, StoryObj } from '@storybook/react-vite';
import { Progress } from './progress.js';

const meta = {
  title: 'v4/Progress',
  component: Progress,
  argTypes: {
    prominent: { control: 'boolean' },
    thin: { control: 'boolean' },
    value: { control: 'select', options:[0, 25, 50, 75, 100] },
  },
} satisfies Meta<typeof Progress>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { value: 50, max: 100, prominent: false, thin: false, 'aria-label': 'Fill progress' } };

export const Variants: Story = {
  render: () => (
    <div style={{ display: 'grid', gap: 16, maxWidth: 420 }}>
      <Progress value={35} max={100} aria-label="35 percent" />
      <Progress value={72} max={100} prominent aria-label="72 percent prominent" />
      <Progress value={60} max={100} thin aria-label="60 percent thin" />
      <Progress aria-label="Loading" />
    </div>
  ),
};
