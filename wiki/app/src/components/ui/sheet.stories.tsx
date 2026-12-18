import type { ComponentProps } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Sheet, SheetContent, SheetTrigger } from './sheet.js';
import { Button } from './button.js';

type SheetArgs = Pick<ComponentProps<typeof Sheet>, 'open' | 'modal'>
  & Pick<ComponentProps<typeof SheetContent>, 'side' | 'title' | 'closeLabel' | 'children'>;

const meta = {
  title: 'v4/Sheet',
  component: Sheet,
  argTypes: {
    open: { control: 'boolean' },
    modal: { control: 'boolean' },
    side: { control: 'select', options: ['left', 'right'] },
    title: { control: 'text' },
    closeLabel: { control: 'text' },
    children: { control: 'text' },
  },
} satisfies Meta<SheetArgs>;

export default meta;
type Story = StoryObj<SheetArgs>;

export const Default: Story = {
  args: {
    open: true,
    modal: true,
    side: 'left',
    title: 'Navigation',
    closeLabel: 'Close',
    children: 'Pages and catalogues of the connected product.',
  },
  render: ({ open, modal, children, ...panel }) => (
    <Sheet key={String(open)} defaultOpen={open} modal={modal}>
      <SheetTrigger asChild><Button variant="outline" size="sm">Open navigation</Button></SheetTrigger>
      <SheetContent {...panel} aria-describedby={undefined}>
        <p>{children}</p>
      </SheetContent>
    </Sheet>
  ),
};

export const Drawer: Story = {
  render: () => (
    <Sheet defaultOpen>
      <SheetTrigger asChild><Button variant="outline" size="sm">Open navigation</Button></SheetTrigger>
      <SheetContent side="left" title="Navigation">
        <p style={{ margin: 0 }}>Pages and catalogues of the connected product.</p>
      </SheetContent>
    </Sheet>
  ),
};
