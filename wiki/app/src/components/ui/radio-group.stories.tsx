import type { Meta, StoryObj } from '@storybook/react-vite';
import { RadioGroup, RadioGroupItem } from './radio-group.js';

const meta = {
  title: 'v4/Radio Group',
  component: RadioGroup,
  argTypes: {
    disabled: { control: 'boolean' },
    required: { control: 'boolean' },
    'aria-invalid': { control: 'boolean' },
    orientation: { control: 'select', options:['horizontal', 'vertical'] },
    value: { control: 'select', options:['table', 'source'] },
  },
} satisfies Meta<typeof RadioGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { value: 'table', disabled: false, orientation: 'horizontal', 'aria-label': 'View', 'aria-invalid': false },
  render: ({ value, ...args }) => (
    <RadioGroup key={value} defaultValue={value ?? undefined} {...args}>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><RadioGroupItem value="table" /> Table</label>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><RadioGroupItem value="source" /> Source</label>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><RadioGroupItem value="both" disabled /> Both (unavailable)</label>
    </RadioGroup>
  ),
};
