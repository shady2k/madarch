import { useState, type ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { SegmentedChoice } from './segmented-choice.js';

function InteractiveChoice(args: ComponentProps<typeof SegmentedChoice>) {
  const [value, setValue] = useState(args.value);
  return <SegmentedChoice {...args} value={value} onChange={(next) => { setValue(next); args.onChange(next); }} />;
}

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
  argTypes: {
    label: { control: 'text' },
    value: { control: 'select', options:['graph', 'table', 'source'] },
    disabled: { control: 'boolean' },
  },
} satisfies Meta<typeof SegmentedChoice>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { disabled: false },
  render: (args) => <InteractiveChoice key={args.value} {...args} />,
};

export const Disabled: Story = {
  args: {
    disabled: true,
  },
  render: function Render(args) {
    return <SegmentedChoice {...args} />;
  },
};
