import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { FactChart } from './fact-chart.js';

const FACT_ROWS = [
  { label: 'components', value: 42, href: '#components' },
  { label: 'sections', value: 27, href: '#sections' },
  { label: 'templates', value: 18, href: '#templates' },
  { label: 'views', value: 9, href: '#views' },
] as const;

const meta = {
  title: 'v4/Fact Chart',
  component: FactChart,
  args: {
    display: 'bar',
    rows: FACT_ROWS,
    labelTitle: 'Area',
    valueTitle: 'Modules',
    note: 'No values to draw',
  },
  argTypes: {
    display: { control: 'select', options: ['bar', 'treemap', 'timeline'] },
    labelTitle: { control: 'text' },
    valueTitle: { control: 'text' },
    note: { control: 'text' },
  },
} satisfies Meta<typeof FactChart>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Treemap: Story = {
  args: {
    display: 'treemap',
  },
};

export const Timeline: Story = {
  args: {
    display: 'timeline',
  },
};

export const Empty: Story = {
  args: {
    rows: [],
  },
};

export const TextRows: Story = {
  args: {
    rows: [
      { label: 'PostgreSQL', value: '16.4' },
      { label: 'Bun', value: '1.4.5' },
      { label: 'TypeScript', value: '7.0.2' },
    ],
  },
};
