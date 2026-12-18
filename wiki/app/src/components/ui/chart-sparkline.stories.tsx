import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChartSparkline } from './charts.js';

const SPARK = [3, 5, 4, 8, 6, 9, 7, 11, 10, 12, 9, 14] as const;

const meta = {
  title: 'v4/Chart Sparkline',
  component: ChartSparkline,
  args: {
    title: 'Published units per run',
    values: SPARK,
    width: 240,
    height: 48,
    note: 'No values to draw',
  },
  argTypes: {
    title: { control: 'text' },
    note: { control: 'text' },
    width: { control: 'select', options: [160, 240, 360] },
    height: { control: 'select', options: [36, 48, 72] },
  },
} satisfies Meta<typeof ChartSparkline>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  args: {
    values: [],
  },
};
