import type { Meta, StoryObj } from '@storybook/react-vite';
import { Sheet, SheetContent, SheetTrigger } from './sheet.js';
import { Button } from './button.js';

const meta = {
  title: 'v4/Sheet',
  component: Sheet,
} satisfies Meta<typeof Sheet>;

export default meta;
type Story = StoryObj<typeof meta>;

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
