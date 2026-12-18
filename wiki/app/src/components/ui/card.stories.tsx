import type { Meta, StoryObj } from '@storybook/react-vite';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './card.js';

const meta = {
  title: 'v4/Card',
  component: Card,
  argTypes: {
    floating: { control: 'boolean' },
    children: { control: 'text' },
  },
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { floating: false, children: 'Column bodies and evidence live inside the card.' },
  render: ({ children, ...args }) => (
    <div className="relative">
      <Card {...args}>
        <CardHeader>
          <CardTitle>Table: users</CardTitle>
          <CardDescription>Columns, constraints and indexes of the entity.</CardDescription>
        </CardHeader>
        <CardContent>{children}</CardContent>
      </Card>
    </div>
  ),
};
