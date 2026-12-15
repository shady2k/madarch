import type { Meta, StoryObj } from '@storybook/react-vite';
import { Toggle } from './toggle.js';

const meta = {
  title: 'v4/Toggle',
  component: Toggle,
} satisfies Meta<typeof Toggle>;

export default meta;
type Story = StoryObj<typeof meta>;

export const PressedAndIdle: Story = {
  render: () => (
    <div style={{ display: 'flex', gap: 8 }}>
      <Toggle aria-label="Soft wrap">Wrap</Toggle>
      <Toggle aria-label="Soft wrap on" defaultPressed>Wrap on</Toggle>
      <Toggle aria-label="Disabled" disabled>Disabled</Toggle>
    </div>
  ),
};
