import type { Meta, StoryObj } from '@storybook/react-vite';
import { Badge } from './badge.js';
import { Input } from './input.js';
import { SyntaxToken } from './syntax-token.js';
import {
  BulletList, CodeFrame, DefinitionList, DefinitionTerm, DefinitionValue, FieldLabel, Form,
  InlineGroup, ListItem, Metadata, OrderedList, PageArticle, PageHeader, PageHeadline, PageSection,
  PageTitle, Paragraph, Preformatted, SectionTitle, SmallTitle, Text, TextLink,
} from './typography.js';

const meta = {
  title: 'v4/Typography',
  component: Paragraph,
  args: {
    children: 'Orders represent customer purchases recorded in the primary PostgreSQL store.',
    tone: 'secondary',
    small: false,
  },
  argTypes: {
    children: { control: 'text' },
    tone: { control: 'select', options: ['secondary', 'muted'] },
    small: { control: 'boolean' },
    wrap: { control: 'select', options: ['anywhere'] },
  },
} satisfies Meta<typeof Paragraph>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {
  render: (args) => (
    <PageArticle className="max-w-2xl">
      <PageHeader>
        <PageHeadline>
          <PageTitle>Order validation</PageTitle>
          <Badge variant="code">code.module</Badge>
        </PageHeadline>
        <Metadata>src/domain/order.ts · Updated 15 Nov 2026</Metadata>
      </PageHeader>
      <PageSection>
        <SectionTitle>Overview</SectionTitle>
        <Paragraph {...args} />
      </PageSection>
    </PageArticle>
  ),
};

export const ListsAndDefinitions: Story = {
  render: () => (
    <PageArticle className="max-w-2xl space-y-4">
      <PageSection>
        <SectionTitle>Key properties</SectionTitle>
        <BulletList>
          <ListItem>Validates totals before submission</ListItem>
          <ListItem>Records immutable evidence anchors</ListItem>
        </BulletList>
        <OrderedList compact>
          <ListItem>Parse source lines</ListItem>
          <ListItem>Bind evidence edges</ListItem>
        </OrderedList>
      </PageSection>
      <PageSection>
        <SmallTitle emphasis>Metadata</SmallTitle>
        <DefinitionList columns>
          <DefinitionTerm>Repository</DefinitionTerm>
          <DefinitionValue>atlas</DefinitionValue>
          <DefinitionTerm>Entry point</DefinitionTerm>
          <DefinitionValue>src/domain/order.ts</DefinitionValue>
        </DefinitionList>
      </PageSection>
    </PageArticle>
  ),
};

export const CodeAndLinks: Story = {
  render: () => (
    <PageArticle className="max-w-2xl space-y-3">
      <CodeFrame>
        <Preformatted className="m-0 p-3">
          <SyntaxToken colors={{ color: 'var(--text)' }}>const total = items.reduce((sum, item) =&gt; sum + item.price, 0);</SyntaxToken>
        </Preformatted>
      </CodeFrame>
      <InlineGroup flush>
        <Text small muted>Reference:</Text>
        <TextLink href="#order-spec" emphasis>Order specification</TextLink>
      </InlineGroup>
    </PageArticle>
  ),
};

export const FieldLabels: Story = {
  render: () => (
    <Form className="my-0 max-w-md">
      <FieldLabel stacked>
        Product folder
        <Input placeholder="/path/to/product" aria-label="Product folder" />
      </FieldLabel>
      <FieldLabel stacked small muted>
        Optional description
        <Input placeholder="Short summary" aria-label="Optional description" />
      </FieldLabel>
    </Form>
  ),
};
