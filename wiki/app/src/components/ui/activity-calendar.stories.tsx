import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { ActivityCalendar, type ChartDay } from './charts.js';
import { KitNarrow } from './kit-preview.js';

const DAYS: readonly ChartDay[] = Array.from({ length: 90 }, (_, index) => {
  const at = new Date(Date.UTC(2026, 7, 17 + index));
  return { date: at.toISOString().slice(0, 10), count: (index * 7 + (index % 5) * 3) % 13 };
});

const meta = {
  title: 'v4/Activity Calendar',
  component: ActivityCalendar,
  args: {
    title: 'Interactive fill activity',
    days: DAYS,
    note: 'No activity to draw',
  },
  argTypes: {
    title: { control: 'text' },
    note: { control: 'text' },
  },
} satisfies Meta<typeof ActivityCalendar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = {
  args: {
    days: [],
  },
};

export const Narrow: Story = {
  render: (args) => (
    <KitNarrow>
      <ActivityCalendar {...args} />
    </KitNarrow>
  ),
};
