import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { ChartTreemap, type ChartNode } from './charts.js';
import { KitNarrow } from './kit-preview.js';

const REPOSITORY: readonly ChartNode[] = [
  { label: 'src', children: [{ label: 'fill', value: 412 }, { label: 'graph', value: 268 }, { label: 'service', value: 196 }, { label: 'knowledge', value: 154 }] },
  { label: 'wiki/app', children: [{ label: 'components', value: 231 }, { label: 'styles', value: 88 }, { label: 'page.tsx', value: 64 }] },
  { label: 'samples', children: [{ label: 'fixtures', value: 142 }, { label: 'fill', value: 96 }] },
  { label: 'docs', value: 120 },
];

const CATALOGUE: readonly ChartNode[] = Array.from({ length: 40 }, (_, index) => ({
  label: `kind-${String(index + 1)}`,
  value: 40 - index,
}));

function folded(nodes: readonly ChartNode[], budget: number): ChartNode[] {
  const sorted = [...nodes].sort((left, right) => (right.value ?? 0) - (left.value ?? 0));
  if (sorted.length <= budget) return sorted;
  const kept = sorted.slice(0, budget - 1);
  const rest = sorted.slice(budget - 1);
  return [
    ...kept,
    {
      label: `+${String(rest.length)} more`,
      value: rest.reduce((sum, node) => sum + (node.value ?? 0), 0),
      color: 'var(--surface-soft)',
      textColor: 'var(--text)',
    },
  ];
}

const meta = {
  title: 'v4/Chart Treemap',
  component: ChartTreemap,
  args: {
    title: 'Repository bytes',
    nodes: REPOSITORY,
    width: 640,
    height: 240,
    note: 'No values to draw',
  },
  argTypes: {
    title: { control: 'text' },
    note: { control: 'text' },
    width: { control: 'select', options: [390, 520, 640] },
    height: { control: 'select', options: [180, 240, 300] },
  },
} satisfies Meta<typeof ChartTreemap>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Folded: Story = {
  args: {
    title: 'Catalogue kinds',
    nodes: folded(CATALOGUE, 6),
  },
};

export const MissingValues: Story = {
  args: {
    nodes: [{ label: 'src', value: 412 }, { label: 'unmeasured' }],
  },
};

export const Empty: Story = {
  args: {
    nodes: [{ label: 'nothing yet' }],
  },
};

export const Narrow: Story = {
  args: {
    width: 390,
    height: 180,
  },
  render: (args) => (
    <KitNarrow>
      <ChartTreemap {...args} />
    </KitNarrow>
  ),
};
