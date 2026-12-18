import type { Meta, StoryObj } from '@storybook/react-vite';
import { DialogPreview } from './dialog.js';
import { Button } from './button.js';

const meta = {
  title: 'v4/Dialog',
  component: DialogPreview,
  argTypes: {
    title: { control: 'text' },
    description: { control: 'text' },
    children: { control: 'text' },
  },
} satisfies Meta<typeof DialogPreview>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    title: 'Table evidence',
    description: 'Where this table came from in the recorded revision.',
    children: 'src/db/schema.sql, lines 12–38.',
    footer: <Button variant="default" size="default">Open source</Button>,
  },
};

export const Preview: Story = {
  args: {
    title: 'Table evidence',
    description: 'Where this table came from in the recorded revision.',
    children: <p style={{ margin: 0 }}>src/db/schema.sql, lines 12–38.</p>,
    footer: <><Button variant="outline" size="sm">Cancel</Button><Button size="default">Open source</Button></>,
  },
};
