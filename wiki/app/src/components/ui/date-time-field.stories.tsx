import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { DateTimeField, type DateTimeLabels } from './date-time-field.js';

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
  title: 'v4/Date Time Field',
  component: DateTimeField,
  args: {
    label: 'From',
    value: '2026-11-15T12:22:19.850Z',
    locale: 'en',
    labels: DATE_TIME_LABELS,
    testId: 'story-date-time-field',
    onChange: (_value: string) => undefined,
  },
  argTypes: {
    label: { control: 'text' },
    value: { control: 'text' },
    locale: { control: 'select', options: ['en', 'ru'] },
  },
} satisfies Meta<typeof DateTimeField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    useEffect(() => { setValue(args.value); }, [args.value]);
    return <DateTimeField {...args} value={value} onChange={(next) => { setValue(next); args.onChange(next); }} />;
  },
};

export const Empty: Story = {
  ...Default,
  args: {
    value: '',
  },
};

export const RussianLocale: Story = {
  ...Default,
  args: {
    label: 'С',
    locale: 'ru',
    labels: {
      none: 'Любое время',
      title: 'Выбор времени',
      clear: 'Очистить',
      done: 'Готово',
      hour: 'Часы',
      minute: 'Минуты',
      second: 'Секунды',
      previous: 'Предыдущий месяц',
      next: 'Следующий месяц',
      close: 'Закрыть',
    },
  },
};
