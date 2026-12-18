import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChartHeatmap, type ChartMatrix } from './charts.js';

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
const COLS = ['W45', 'W46', 'W47', 'W48', 'W49'] as const;
const VALUES = [
  [6, 8, 3, 9, 5],
  [4, 7, 9, 2, 8],
  [5, 3, 6, 7, 4],
  [9, 2, 4, 8, 6],
  [3, 6, 8, 5, 7],
  [1, 2, 1, 3, 2],
  [0, 1, 2, 1, 0],
] as const;

const MATRIX: ChartMatrix = {
  rows: WEEKDAYS,
  cols: COLS,
  values: VALUES,
};

const meta = {
  title: 'v4/Chart Heatmap',
  component: ChartHeatmap,
  args: {
    title: 'Weekly activity',
    matrix: MATRIX,
    mark: 'cell',
    printValues: true,
    width: 560,
    height: 260,
    note: 'No values to draw',
  },
  argTypes: {
    title: { control: 'text' },
    mark: { control: 'select', options: ['cell', 'dot', 'calendar'] },
    printValues: { control: 'boolean' },
    note: { control: 'text' },
    width: { control: 'select', options: [390, 560, 640] },
    height: { control: 'select', options: [200, 260, 320] },
  },
} satisfies Meta<typeof ChartHeatmap>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const DotMarks: Story = {
  args: {
    mark: 'dot',
    printValues: false,
  },
};

export const Empty: Story = {
  args: {
    matrix: { rows: WEEKDAYS, cols: [], values: [] },
  },
};
