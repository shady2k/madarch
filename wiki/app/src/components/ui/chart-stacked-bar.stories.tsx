import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChartStackedBar, type ChartSeries } from './charts.js';
import { KitNarrow } from './kit-preview.js';

const GROUPS = ['11 Nov', '12 Nov', '13 Nov', '14 Nov', '15 Nov'] as const;

const SERIES: readonly ChartSeries[] = [
  { name: 'Published', data: [42, 51, 38, 60, 47] },
  { name: 'Failed', data: [3, 1, 5, 2, 4] },
  { name: 'Blocked', data: [6, 4, 2, 5, 3] },
];

const meta = {
  title: 'v4/Chart Stacked Bar',
  component: ChartStackedBar,
  args: {
    title: 'Fill outcomes by day',
    groups: GROUPS,
    series: SERIES,
    normalize: false,
    width: 520,
    height: 240,
    note: 'No values to draw',
  },
  argTypes: {
    title: { control: 'text' },
    normalize: { control: 'boolean' },
    note: { control: 'text' },
    width: { control: 'select', options: [390, 520, 640] },
    height: { control: 'select', options: [200, 240, 300] },
  },
} satisfies Meta<typeof ChartStackedBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Normalized: Story = {
  args: {
    normalize: true,
  },
};

export const Empty: Story = {
  args: {
    groups: [],
    series: [],
  },
};

export const Narrow: Story = {
  args: {
    width: 390,
    height: 200,
  },
  render: (args) => (
    <KitNarrow>
      <ChartStackedBar {...args} />
    </KitNarrow>
  ),
};
