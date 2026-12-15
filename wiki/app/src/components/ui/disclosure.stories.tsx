import type { Meta, StoryObj } from '@storybook/react-vite';
import { Disclosure, DisclosureSummary } from './disclosure.js';

const meta = {
  title: 'v4/Disclosure',
  component: Disclosure,
} satisfies Meta<typeof Disclosure>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CardDisclosure: Story = {
  render: () => (
    <Disclosure card>
      <DisclosureSummary>Evidence and provenance</DisclosureSummary>
      <p style={{ margin: 0 }}>Read from the recorded revision of src/db/schema.sql.</p>
    </Disclosure>
  ),
};
