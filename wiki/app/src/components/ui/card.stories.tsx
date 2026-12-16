import type { Meta, StoryObj } from '@storybook/react-vite';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from './card.js';

const meta = {
  title: 'v4/Card',
  component: Card,
} satisfies Meta<typeof Card>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: () => (
    <Card>
      <CardHeader>
        <CardTitle>Table: users</CardTitle>
        <CardDescription>Columns, constraints and indexes of the entity.</CardDescription>
      </CardHeader>
      <CardContent>Column bodies and evidence live inside the card.</CardContent>
    </Card>
  ),
};
