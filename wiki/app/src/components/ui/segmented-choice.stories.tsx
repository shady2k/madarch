import { useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { SegmentedChoice } from './segmented-choice.js';

const meta = {
  title: 'v4/SegmentedChoice',
  component: SegmentedChoice,
  args: {
    label: 'View',
    testId: 'story-segmented-choice',
    value: 'graph',
    options: [
      { value: 'graph', label: 'Graph', testId: 'story-graph' },
      { value: 'table', label: 'Table', testId: 'story-table' },
      { value: 'source', label: 'Source', testId: 'story-source' },
    ],
    onChange: (_value: string) => undefined,
  },
} satisfies Meta<typeof SegmentedChoice>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    return <SegmentedChoice {...args} value={value} onChange={(next) => { setValue(next); args.onChange(next); }} />;
  },
};

export const Disabled: Story = {
  args: {
    disabled: true,
  },
  render: function Render(args) {
    return <SegmentedChoice {...args} />;
  },
};
