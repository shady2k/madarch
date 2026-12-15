import type { Meta, StoryObj } from '@storybook/react-vite';
import { Checkbox } from './checkbox.js';

const meta = {
  title: 'v4/Checkbox',
  component: Checkbox,
} satisfies Meta<typeof Checkbox>;

export default meta;
type Story = StoryObj<typeof meta>;

export const States: Story = {
  render: () => (
    <div style={{ display: 'grid', gap: 12 }}>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Checkbox /> Unchecked</label>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Checkbox defaultChecked /> Checked</label>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Checkbox checked="indeterminate" /> Indeterminate</label>
      <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Checkbox disabled /> Disabled</label>
    </div>
  ),
};
