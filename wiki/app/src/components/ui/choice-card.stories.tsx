import type { Meta, StoryObj } from '@storybook/react-vite';
import { ChoiceCard, ChoiceDescription } from './choice-card.js';
import { Checkbox } from './checkbox.js';

const meta = {
  title: 'v4/Choice Card',
  component: ChoiceCard,
  argTypes: {
    children: { control: 'text' },
  },
} satisfies Meta<typeof ChoiceCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { children: 'Table view' },
  render: ({ children, ...args }) => (
    <ChoiceCard {...args}>
      <Checkbox defaultChecked />
      <span>{children}<ChoiceDescription>Columns, keys and indexes on one page.</ChoiceDescription></span>
    </ChoiceCard>
  ),
};

export const CheckedAndIdle: Story = {
  render: () => (
    <div style={{ display: 'grid', gap: 8, maxWidth: 360 }}>
      <ChoiceCard>
        <Checkbox aria-label="Table view" defaultChecked />
        <span>Table view<ChoiceDescription>Columns, keys and indexes on one page.</ChoiceDescription></span>
      </ChoiceCard>
      <ChoiceCard>
        <Checkbox aria-label="Source view" />
        <span>Source view<ChoiceDescription>Raw DDL pinned to a revision.</ChoiceDescription></span>
      </ChoiceCard>
    </div>
  ),
};
