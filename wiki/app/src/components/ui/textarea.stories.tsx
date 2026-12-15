import type { Meta, StoryObj } from '@storybook/react-vite';
import { Textarea } from './textarea.js';

const meta = {
  title: 'v4/Textarea',
  component: Textarea,
} satisfies Meta<typeof Textarea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = { args: { placeholder: 'Describe the decision…' } };
export const Invalid: Story = { args: { 'aria-invalid': true, defaultValue: 'A value that needs attention' } };
export const Disabled: Story = { args: { disabled: true, defaultValue: 'Read only source description' } };
