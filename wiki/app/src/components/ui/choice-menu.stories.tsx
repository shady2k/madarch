import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChoiceMenu, type ChoiceMenuOption } from './choice-menu.js';

const OPTIONS: readonly ChoiceMenuOption[] = [
  { value: '', label: 'All' },
  { value: 'fill', label: 'Fill' },
  { value: 'plugin', label: 'Plugin' },
  { value: 'agent', label: 'Agent' },
];

const meta = {
  title: 'v4/Choice Menu',
  component: ChoiceMenu,
  args: {
    label: 'Source',
    value: '',
    options: OPTIONS,
    labelled: false,
    open: false,
    testId: 'story-choice-menu',
    onChange: (_value: string) => undefined,
  },
  argTypes: {
    label: { control: 'text' },
    value: { control: 'select', options: ['', 'fill', 'plugin', 'agent'] },
    labelled: { control: 'boolean' },
    disabledReason: { control: 'text' },
    open: { control: 'boolean' },
  },
} satisfies Meta<typeof ChoiceMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [value, setValue] = useState(args.value);
    const [open, setOpen] = useState(Boolean(args.open));
    useEffect(() => { setValue(args.value); }, [args.value]);
    useEffect(() => { setOpen(Boolean(args.open)); }, [args.open]);
    return (
      <div className={open ? 'pb-48' : undefined}>
        <ChoiceMenu
          {...args}
          value={value}
          open={open}
          onOpenChange={(next) => { setOpen(next); args.onOpenChange?.(next); }}
          onChange={(next) => { setValue(next); args.onChange(next); }}
        />
      </div>
    );
  },
};

export const Chosen: Story = {
  ...Default,
  args: {
    value: 'fill',
  },
};

export const Labelled: Story = {
  ...Default,
  args: {
    value: 'fill',
    labelled: true,
  },
};

export const Open: Story = {
  ...Default,
  args: {
    value: 'fill',
    open: true,
  },
};

export const Disabled: Story = {
  args: {
    value: 'fill',
    disabledReason: 'Unavailable while offline',
  },
};
