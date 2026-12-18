import type { Meta, StoryObj } from '@storybook/react-vite';
import '../../i18n.js';
import { Button } from './button.js';
import { OfflineAction } from './offline-action.js';

const meta = {
  title: 'v4/Offline Action',
  component: OfflineAction,
  args: {
    offline: false,
    children: <Button variant="default" size="default">Start fill</Button>,
  },
  argTypes: {
    offline: { control: 'boolean' },
  },
} satisfies Meta<typeof OfflineAction>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <OfflineAction offline={args.offline}>
      <Button
        variant="default"
        size="default"
        disabled={args.offline}
        disabledReason="Actions are unavailable while disconnected"
      >
        Start fill
      </Button>
    </OfflineAction>
  ),
};

export const Offline: Story = {
  ...Default,
  args: {
    offline: true,
  },
};
