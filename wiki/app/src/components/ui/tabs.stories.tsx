import type { Meta, StoryObj } from '@storybook/react-vite';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './tabs.js';

const meta = {
  title: 'v4/Tabs',
  component: Tabs,
  argTypes: {
    value: { control: 'select', options:['table', 'source'] },
    orientation: { control: 'select', options:['horizontal', 'vertical'] },
    activationMode: { control: 'select', options:['automatic', 'manual'] },
  },
} satisfies Meta<typeof Tabs>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  args: { value: 'table', orientation: 'horizontal', activationMode: 'automatic' },
  render: ({ value, ...args }) => (
    <Tabs key={value} defaultValue={value} {...args}>
      <TabsList aria-label="Table view">
        <TabsTrigger value="table">Table</TabsTrigger>
        <TabsTrigger value="source">Source</TabsTrigger>
      </TabsList>
      <TabsContent value="table">Columns, keys and indexes of the table.</TabsContent>
      <TabsContent value="source">The raw DDL and the line it was read from.</TabsContent>
    </Tabs>
  ),
};

export const PageTabs: Story = {
  render: () => (
    <Tabs defaultValue="table" style={{ width: 'min(720px, 100%)' }}>
      <TabsList aria-label="Table view">
        <TabsTrigger value="table">Table</TabsTrigger>
        <TabsTrigger value="source">Source</TabsTrigger>
      </TabsList>
      <TabsContent value="table">Columns, keys and indexes of the table.</TabsContent>
      <TabsContent value="source">The raw DDL and the line it was read from.</TabsContent>
    </Tabs>
  ),
};

export const DisabledTab: Story = {
  render: () => (
    <Tabs defaultValue="table">
      <TabsList aria-label="Views">
        <TabsTrigger value="table">Table</TabsTrigger>
        <TabsTrigger value="source" disabled>Source</TabsTrigger>
      </TabsList>
      <TabsContent value="table">Only the table view is available here.</TabsContent>
    </Tabs>
  ),
};
