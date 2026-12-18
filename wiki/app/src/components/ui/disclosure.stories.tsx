import type { Meta, StoryObj } from '@storybook/react-vite';
import { Disclosure, DisclosureSummary } from './disclosure.js';

const meta = {
  title: 'v4/Disclosure',
  component: Disclosure,
  argTypes: {
    card: { control: 'boolean' },
    anchor: { control: 'boolean' },
    small: { control: 'boolean' },
    open: { control: 'boolean' },
  },
} satisfies Meta<typeof Disclosure>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: {
    card: true,
    anchor: false,
    small: false,
    open: true,
    children: (
      <>
        <DisclosureSummary>Evidence and provenance</DisclosureSummary>
        <p>Read from the recorded revision of src/db/schema.sql.</p>
      </>
    ),
  },
};

export const CardDisclosure: Story = {
  render: () => (
    <Disclosure card>
      <DisclosureSummary>Evidence and provenance</DisclosureSummary>
      <p style={{ margin: 0 }}>Read from the recorded revision of src/db/schema.sql.</p>
    </Disclosure>
  ),
};
