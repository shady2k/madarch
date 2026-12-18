import type { Meta, StoryObj } from '@storybook/react-vite';
import { Textarea } from './textarea.js';

const meta = {
  title: 'v4/Textarea',
  component: Textarea,
  argTypes: {
    placeholder: { control: 'text' },
    defaultValue: { control: 'text' },
    disabled: { control: 'boolean' },
    readOnly: { control: 'boolean' },
    'aria-invalid': { control: 'boolean' },
    rows: { control: 'select', options:[2, 3, 5, 8] },
  },
} satisfies Meta<typeof Textarea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    placeholder: 'Describe the decision…',
    defaultValue: '',
    rows: 3,
    disabled: false,
    readOnly: false,
    'aria-invalid': false,
    'aria-label': 'Decision description',
  },
  render: (args) => <Textarea key={String(args.defaultValue)} {...args} />,
};
export const Invalid: Story = { args: { 'aria-invalid': true, defaultValue: 'A value that needs attention' } };
export const Disabled: Story = { args: { disabled: true, defaultValue: 'Read only source description' } };
