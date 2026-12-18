import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChartBar, type ChartRow } from './charts.js';
import { KitNarrow } from './kit-preview.js';

const BARS: readonly ChartRow[] = [
  { label: 'components', value: 3210 },
  { label: 'sections', value: 1840 },
  { label: 'templates', value: 912 },
  { label: 'views', value: 640 },
  { label: 'styles', value: 388 },
];

const meta = {
  title: 'v4/Chart Bar',
  component: ChartBar,
  args: {
    title: 'Lines by area',
    rows: BARS,
    width: 520,
    height: 220,
    note: 'No values to draw',
  },
  argTypes: {
    title: { control: 'text' },
    note: { control: 'text' },
    width: { control: 'select', options: [390, 520, 640] },
    height: { control: 'select', options: [180, 220, 280] },
  },
} satisfies Meta<typeof ChartBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  args: {
    rows: [],
  },
};

export const Narrow: Story = {
  args: {
    rows: BARS.slice(0, 3),
    width: 390,
    height: 180,
  },
  render: (args) => (
    <KitNarrow>
      <ChartBar {...args} />
    </KitNarrow>
  ),
};
