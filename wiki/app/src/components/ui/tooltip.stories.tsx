import type { ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip.js';
import { Button } from './button.js';

type TooltipArgs = Pick<ComponentProps<typeof Tooltip>, 'open'>
  & Pick<ComponentProps<typeof TooltipContent>, 'side' | 'align' | 'children'>;

const meta = {
  title: 'v4/Tooltip',
  component: Tooltip,
  argTypes: {
    open: { control: 'boolean' },
    side: { control: 'select', options: ['top', 'right', 'bottom', 'left'] },
    align: { control: 'select', options: ['start', 'center', 'end'] },
    children: { control: 'text' },
  },
} satisfies Meta<TooltipArgs>;

export default meta;
type Story = StoryObj<TooltipArgs>;

export const Default: Story = {
  args: { open: true, side: 'bottom', align: 'center', children: 'Read from the recorded revision.' },
  render: ({ open, ...content }) => (
    <Tooltip open={open}>
      <TooltipTrigger asChild><Button variant="outline" size="sm">Hover or focus</Button></TooltipTrigger>
      <TooltipContent {...content} />
    </Tooltip>
  ),
};
