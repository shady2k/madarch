import type { Meta, StoryObj } from '@storybook/react-vite';
import { Alert, AlertDescription } from './alert.js';
import { Button } from './button.js';
import { ConfirmationPanel } from './confirmation-panel.js';
import { KitNarrow } from './kit-preview.js';
import { InlineGroup, ListItem, Paragraph, PlainList } from './typography.js';

const meta = {
  title: 'v4/Confirmation Panel',
  component: ConfirmationPanel,
  args: {
    'aria-label': 'Confirm reset',
    children: 'Resetting the catalogue clears generated pages while keeping authored notes.',
  },
  argTypes: {
    'aria-label': { control: 'text' },
    children: { control: 'text' },
    className: { control: 'text' },
  },
} satisfies Meta<typeof ConfirmationPanel>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: ({ children, ...rest }) => (
    <ConfirmationPanel {...rest}>
      <Paragraph>{children}</Paragraph>
      <InlineGroup flush>
        <Button variant="default" size="default">Confirm</Button>
        <Button variant="ghost" size="default">Cancel</Button>
      </InlineGroup>
    </ConfirmationPanel>
  ),
};

export const WithPlanDetails: Story = {
  render: () => (
    <ConfirmationPanel aria-label="Fresh fill confirmation">
      <Paragraph>This action will update the following targets:</Paragraph>
      <PlainList flush>
        <ListItem>Generated pages: 12</ListItem>
        <ListItem>Store: ~/madarch/products/atlas/store</ListItem>
        <ListItem>Kept authored notes: 4</ListItem>
      </PlainList>
      <InlineGroup flush>
        <Button variant="default" size="default">Run fresh fill</Button>
        <Button variant="ghost" size="default">Cancel</Button>
      </InlineGroup>
    </ConfirmationPanel>
  ),
};

export const ErrorState: Story = {
  render: () => (
    <ConfirmationPanel aria-label="Delete record">
      <Paragraph>Delete the authored note “Deployment boundaries”?</Paragraph>
      <Alert variant="problem">
        <AlertDescription>The record changed since you opened it. Reload before deleting.</AlertDescription>
      </Alert>
      <InlineGroup flush>
        <Button variant="default" size="default">Reload</Button>
        <Button variant="ghost" size="default">Cancel</Button>
      </InlineGroup>
    </ConfirmationPanel>
  ),
};

export const Narrow: Story = {
  render: () => (
    <KitNarrow>
      <ConfirmationPanel aria-label="Confirm delete">
        <Paragraph>Delete the selected authored entry?</Paragraph>
        <InlineGroup flush>
          <Button variant="default" size="default">Delete</Button>
          <Button variant="ghost" size="default">Cancel</Button>
        </InlineGroup>
      </ConfirmationPanel>
    </KitNarrow>
  ),
};
