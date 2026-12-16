import type { Meta, StoryObj } from '@storybook/react-vite';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip.js';
import { Button } from './button.js';

const meta = {
  title: 'v4/Tooltip',
  component: Tooltip,
} satisfies Meta<typeof Tooltip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Tooltip defaultOpen>
      <TooltipTrigger asChild><Button variant="outline" size="sm">Hover or focus</Button></TooltipTrigger>
      <TooltipContent>Read from the recorded revision.</TooltipContent>
    </Tooltip>
  ),
};
