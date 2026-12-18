import { useEffect, useState } from 'react';
import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button.js';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup,
  DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from './dropdown-menu.js';

const meta = {
  title: 'v4/Dropdown Menu',
  component: DropdownMenu,
  args: {
    open: true,
    modal: false,
  },
  argTypes: {
    open: { control: 'boolean' },
    modal: { control: 'boolean' },
  },
} satisfies Meta<typeof DropdownMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: function Render(args) {
    const [open, setOpen] = useState(Boolean(args.open));
    const [role, setRole] = useState('everything');
    useEffect(() => { setOpen(Boolean(args.open)); }, [args.open]);
    return (
      <div className={open ? 'pb-56' : undefined}>
        <DropdownMenu open={open} modal={args.modal} onOpenChange={(next) => { setOpen(next); args.onOpenChange?.(next); }}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="default">Perspective</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>Reader role</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuRadioGroup value={role} onValueChange={setRole}>
              <DropdownMenuRadioItem value="everything">Everything</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="developer">Developer</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="architect">Architect</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            <DropdownMenuItem>Reset preferences</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  },
};

export const Closed: Story = {
  ...Default,
  args: {
    open: false,
  },
};

export const WithDisabledItem: Story = {
  render: function Render(args) {
    const [open, setOpen] = useState(Boolean(args.open));
    useEffect(() => { setOpen(Boolean(args.open)); }, [args.open]);
    return (
      <div className={open ? 'pb-48' : undefined}>
        <DropdownMenu open={open} modal={args.modal} onOpenChange={(next) => { setOpen(next); args.onOpenChange?.(next); }}>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="default">Actions</Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel>Fill actions</DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem>Open source</DropdownMenuItem>
            <DropdownMenuItem>Copy identifier</DropdownMenuItem>
            <DropdownMenuItem disabled>Delete recorded entry</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    );
  },
};
