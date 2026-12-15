import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button.js';
import { Checkbox } from './checkbox.js';
import { ChoiceCard, ChoiceDescription } from './choice-card.js';
import { Dialog, DialogBody, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from './dialog.js';
import { Disclosure, DisclosureSummary } from './disclosure.js';
import { RadioGroup, RadioGroupItem } from './radio-group.js';
import { Sheet, SheetContent, SheetTrigger } from './sheet.js';
import { Textarea } from './textarea.js';
import { Toggle } from './toggle.js';
import { Tooltip, TooltipContent, TooltipTrigger } from './tooltip.js';
import { InlineGroup, Metadata, Paragraph, Stack } from './typography.js';

const meta = { title: 'v4/Component states' } satisfies Meta;
export default meta;
type Story = StoryObj<typeof meta>;

export const Controls: Story = {
  render: () => (
    <Stack grid gap={4}>
      <InlineGroup>
        <Checkbox aria-label="Show metadata" />
        <Checkbox aria-label="Wrap source" defaultChecked />
        <Checkbox aria-label="Select visible rows" checked="indeterminate" />
        <Checkbox aria-label="Read-only setting" checked disabled />
      </InlineGroup>
      <RadioGroup aria-label="File format" defaultValue="sql">
        <ChoiceCard><RadioGroupItem value="sql" />SQL</ChoiceCard>
        <ChoiceCard><RadioGroupItem value="text" />Text <ChoiceDescription>Keep the original formatting.</ChoiceDescription></ChoiceCard>
        <ChoiceCard><RadioGroupItem value="binary" disabled />Binary</ChoiceCard>
      </RadioGroup>
      <InlineGroup>
        <Toggle defaultPressed>Wrap lines</Toggle>
        <Toggle>Show line numbers</Toggle>
        <Toggle disabled>Follow changes</Toggle>
      </InlineGroup>
      <Textarea aria-label="Notes" placeholder="Add a note" />
      <Textarea aria-label="Required notes" placeholder="Add a note" aria-invalid="true" />
      <Textarea aria-label="Read-only notes" defaultValue="A note from the previous revision." disabled />
    </Stack>
  ),
};

export const Overlays: Story = {
  render: () => (
    <Stack grid gap={4}>
      <InlineGroup>
        <Dialog>
          <DialogTrigger asChild><Button variant="outline" size="sm">Open dialog</Button></DialogTrigger>
          <DialogContent>
            <DialogHeader><DialogTitle>Source revision</DialogTitle><DialogDescription>Read the original source at this revision.</DialogDescription></DialogHeader>
            <DialogBody><Metadata>database.sql</Metadata></DialogBody>
          </DialogContent>
        </Dialog>
        <Sheet>
          <SheetTrigger asChild><Button variant="outline" size="sm">Open sheet</Button></SheetTrigger>
          <SheetContent title="Schema"><Paragraph>Tables, indexes and triggers</Paragraph></SheetContent>
        </Sheet>
        <Tooltip>
          <TooltipTrigger asChild><Button variant="ghost" size="sm">Source revision</Button></TooltipTrigger>
          <TooltipContent>Recorded from database.sql</TooltipContent>
        </Tooltip>
      </InlineGroup>
      <Disclosure card>
        <DisclosureSummary>Provenance</DisclosureSummary>
        <Paragraph>Recorded from database.sql</Paragraph>
      </Disclosure>
    </Stack>
  ),
};
