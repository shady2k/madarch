import type { Meta, StoryObj } from '@storybook/react-vite';
import { DateTimePanel, type DateTimeLabels } from './date-time-field.js';
import { DialogPreview } from './dialog.js';

const DATE_TIME_LABELS: DateTimeLabels = {
  none: 'Any time',
  title: 'Pick a moment',
  clear: 'Clear',
  done: 'Done',
  hour: 'Hour',
  minute: 'Minute',
  second: 'Second',
  previous: 'Previous month',
  next: 'Next month',
  close: 'Close',
};

const meta = {
  title: 'v4/Date Time Panel',
  component: DateTimePanel,
  args: {
    value: '2026-11-15T12:22:19.850Z',
    locale: 'en',
    labels: DATE_TIME_LABELS,
    onCommit: (_value: string) => undefined,
    onClear: () => undefined,
  },
  argTypes: {
    value: { control: 'text' },
    locale: { control: 'select', options: ['en', 'ru'] },
  },
} satisfies Meta<typeof DateTimePanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <div className="max-w-sm rounded-[var(--radius-card)] border border-line bg-page p-4">
      <DateTimePanel key={`${args.value}:${args.locale}`} {...args} />
    </div>
  ),
};

export const Empty: Story = {
  ...Default,
  args: {
    value: '',
  },
};

export const InDialogPreview: Story = {
  render: (args) => (
    <DialogPreview title="From" description={args.labels.title}>
      <DateTimePanel key={`${args.value}:${args.locale}`} {...args} />
    </DialogPreview>
  ),
};
