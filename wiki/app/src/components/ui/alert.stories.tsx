import type { Meta, StoryObj } from '@storybook/react-vite';
import { Alert, AlertDescription, AlertTitle } from './alert.js';

const meta = {
  title: 'v4/Alert',
  component: Alert,
  argTypes: {
    variant: { control: 'select', options:['default', 'warning', 'problem'] },
  },
} satisfies Meta<typeof Alert>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    variant: 'default',
    children: (
      <>
        <AlertTitle>Source is read from the graph</AlertTitle>
        <AlertDescription>The excerpt is pinned to a recorded revision.</AlertDescription>
      </>
    ),
  },
};

export const Info: Story = {
  render: () => (
    <Alert>
      <AlertTitle>Source is read from the graph</AlertTitle>
      <AlertDescription>The excerpt below is pinned to a recorded revision.</AlertDescription>
    </Alert>
  ),
};

export const Warning: Story = {
  render: () => (
    <Alert variant="warning">
      <AlertTitle>File changed while open</AlertTitle>
      <AlertDescription>This view shows the new revision from its first line.</AlertDescription>
    </Alert>
  ),
};

export const Problem: Story = {
  render: () => (
    <Alert variant="problem">
      <AlertTitle>Could not read source</AlertTitle>
      <AlertDescription>The graph holds no text for this file.</AlertDescription>
    </Alert>
  ),
};
