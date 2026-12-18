import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { ChartCalendar, type ChartDay } from './charts.js';
import { KitNarrow } from './kit-preview.js';

const DAYS: readonly ChartDay[] = Array.from({ length: 90 }, (_, index) => {
  const at = new Date(Date.UTC(2026, 7, 17 + index));
  return { date: at.toISOString().slice(0, 10), count: (index * 7 + (index % 5) * 3) % 13 };
});

const meta = {
  title: 'v4/Chart Calendar',
  component: ChartCalendar,
  args: {
    title: 'Ninety days of fills',
    days: DAYS,
    width: 640,
    height: 140,
    note: 'No activity to draw',
  },
  argTypes: {
    title: { control: 'text' },
    note: { control: 'text' },
    width: { control: 'select', options: [390, 520, 640] },
    height: { control: 'select', options: [110, 140, 180] },
  },
} satisfies Meta<typeof ChartCalendar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  args: {
    days: [],
  },
};

export const Narrow: Story = {
  args: {
    width: 390,
    height: 110,
  },
  render: (args) => (
    <KitNarrow>
      <ChartCalendar {...args} />
    </KitNarrow>
  ),
};
