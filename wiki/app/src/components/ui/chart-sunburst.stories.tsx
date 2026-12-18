import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChartSunburst, type ChartNode } from './charts.js';

const REPOSITORY: readonly ChartNode[] = [
  { label: 'src', children: [{ label: 'fill', value: 412 }, { label: 'graph', value: 268 }, { label: 'service', value: 196 }, { label: 'knowledge', value: 154 }] },
  { label: 'wiki/app', children: [{ label: 'components', value: 231 }, { label: 'styles', value: 88 }, { label: 'page.tsx', value: 64 }] },
  { label: 'samples', children: [{ label: 'fixtures', value: 142 }, { label: 'fill', value: 96 }] },
  { label: 'docs', value: 120 },
];

const meta = {
  title: 'v4/Chart Sunburst',
  component: ChartSunburst,
  args: {
    title: 'Repository hierarchy',
    nodes: REPOSITORY,
    width: 360,
    height: 360,
    note: 'No values to draw',
  },
  argTypes: {
    title: { control: 'text' },
    note: { control: 'text' },
    width: { control: 'select', options: [280, 360, 420] },
    height: { control: 'select', options: [280, 360, 420] },
  },
} satisfies Meta<typeof ChartSunburst>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  args: {
    nodes: [{ label: 'nothing yet' }],
  },
};
