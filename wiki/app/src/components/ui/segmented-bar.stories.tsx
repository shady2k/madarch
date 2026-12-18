import type { Meta, StoryObj } from '@storybook/react-vite';
import { SegmentedBar, type SegmentedBarProps } from './segmented-bar.js';
import '../../i18n.js';

const meta = {
  title: 'v4/Segmented Bar',
  component: SegmentedBar,
  argTypes: {
    label: { control: 'text' },
    total: { control: 'text' },
    totalTitle: { control: 'text' },
    estimated: { control: 'boolean' },
    emptyText: { control: 'text' },
    summaryLabel: { control: 'text' },
  },
} satisfies Meta<typeof SegmentedBar>;

export default meta;
type Story = StoryObj<typeof meta>;

const distribution = {
  label: 'Files',
  total: '12',
  totalTitle: '12 files',
  summaryLabel: '8 SQL files, 4 text files',
  segments: [
    { key: 'sql', label: 'SQL', value: 8, formattedValue: '8', exactValue: '8 files', paletteIndex: 1 },
    { key: 'text', label: 'Text', value: 4, formattedValue: '4', exactValue: '4 files', paletteIndex: 2 },
  ],
} satisfies SegmentedBarProps;

export const Default: Story = { args: { ...distribution, estimated: false } };

export const Distribution: Story = { args: distribution };

export const Unavailable: Story = {
  args: {
    label: 'Files',
    total: '0',
    summaryLabel: 'File count unavailable',
    segments: [],
    emptyText: 'File count unavailable',
  },
};
