import type { Meta, StoryObj } from '@storybook/react-vite';
import { TechnicalText } from './technical-text.js';

const meta = {
  title: 'v4/Technical Text',
  component: TechnicalText,
} satisfies Meta<typeof TechnicalText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CodeBlock: Story = {
  args: {
    children: 'CREATE TABLE orders (\n  id uuid PRIMARY KEY,\n  created_at timestamptz NOT NULL DEFAULT now()\n);',
  },
};
