import type { Meta, StoryObj } from '@storybook/react-vite';
import { KitWorkAreaSample } from './kit-preview.js';
import { PageLoading, PageLoadingStrip } from './page-loading.js';

const meta = {
  title: 'v4/Page Loading',
  component: PageLoadingStrip,
  args: {
    active: true,
    label: 'Loading page',
  },
  argTypes: {
    active: { control: 'boolean' },
    label: { control: 'text' },
  },
} satisfies Meta<typeof PageLoadingStrip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <KitWorkAreaSample>
      <PageLoadingStrip {...args} />
    </KitWorkAreaSample>
  ),
};

export const Inactive: Story = {
  ...Default,
  args: {
    active: false,
  },
};

export const ColdOpen: Story = {
  render: (args) => <PageLoading label={args.label} />,
};
