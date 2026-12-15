import type { Meta, StoryObj } from '@storybook/react-vite';
import { RadioGroup, RadioGroupItem } from './radio-group.js';

const meta = {
  title: 'v4/Radio Group',
  component: RadioGroup,
} satisfies Meta<typeof RadioGroup>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <RadioGroup defaultValue="table" aria-label="View">
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><RadioGroupItem value="table" /> Table</label>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><RadioGroupItem value="source" /> Source</label>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><RadioGroupItem value="both" disabled /> Both (unavailable)</label>
    </RadioGroup>
  ),
};
