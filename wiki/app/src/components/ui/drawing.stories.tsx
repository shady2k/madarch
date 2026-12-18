import type { Meta, StoryObj } from '@storybook/react-vite';
import { Button } from './button.js';
import {
  ColourSwatch, DiagramFrame, DiagramLoader, DiagramState, DiagramZoomBar, DiagramZoomBox,
  Drawing, DrawingGroup, DrawingPath, DrawingRect, DrawingSurface, DrawingText,
} from './drawing.js';
import { KitDrawingSample } from './kit-preview.js';
import { Metadata, Stack } from './typography.js';

const meta = {
  title: 'v4/Drawing',
  component: DiagramFrame,
  args: {
    state: 'ready',
    heldHeight: 220,
    children: null,
  },
  argTypes: {
    state: { control: 'select', options: ['ready', 'loading', 'empty', 'failed'] },
    heldHeight: { control: 'select', options: [160, 220, 320] },
  },
} satisfies Meta<typeof DiagramFrame>;

export default meta;
type Story = StoryObj<typeof meta>;

function SampleDiagram() {
  return (
    <DrawingSurface variant="frame" width={320} height={160} className="p-4">
      <Drawing width={280} height={120} viewBox="0 0 280 120">
        <DrawingGroup>
          <DrawingRect x={12} y={16} width={96} height={40} rx={6} fill="var(--surface-soft)" stroke="var(--border-strong)" />
          <DrawingRect x={172} y={64} width={96} height={40} rx={6} fill="var(--surface-soft)" stroke="var(--border-strong)" />
          <DrawingPath d="M108 36 L172 84" stroke="var(--text-secondary)" strokeWidth={1.5} fill="none" />
          <DrawingText x={60} y={40} textAnchor="middle" fill="var(--text)" fontSize={12}>orders</DrawingText>
          <DrawingText x={220} y={88} textAnchor="middle" fill="var(--text)" fontSize={12}>line_items</DrawingText>
        </DrawingGroup>
      </Drawing>
    </DrawingSurface>
  );
}

export const Default: Story = {
  render: (args) => (
    <DiagramFrame state={args.state} heldHeight={args.heldHeight}>
      {args.state === 'loading' ? (
        <DiagramLoader label="Drawing diagram" />
      ) : args.state === 'empty' ? (
        <DiagramState role="status">No diagram to display</DiagramState>
      ) : args.state === 'failed' ? (
        <DiagramState role="alert">Could not render diagram</DiagramState>
      ) : (
        <SampleDiagram />
      )}
    </DiagramFrame>
  ),
};

export const Surface: Story = {
  render: () => (
    <KitDrawingSample caption="Renderer-independent drawing surface">
      <DrawingSurface width={160} height={56}>
        <Drawing width={160} height={56} viewBox="0 0 160 56">
          <DrawingGroup>
            <DrawingRect x={1} y={1} width={158} height={54} rx={6} fill="var(--surface-soft)" stroke="var(--border)" />
            <DrawingPath d="M12 42 L148 14" stroke="var(--text-secondary)" strokeWidth={1.5} fill="none" />
            <DrawingText x={14} y={24} fill="var(--text)" fontSize={12}>Sample</DrawingText>
          </DrawingGroup>
        </Drawing>
      </DrawingSurface>
    </KitDrawingSample>
  ),
};

export const ZoomBar: Story = {
  render: () => (
    <Stack gap={2}>
      <DiagramZoomBar>
        <Button size="icon-sm" variant="outline" aria-label="Zoom out">-</Button>
        <Button size="icon-sm" variant="outline" aria-label="Zoom in">+</Button>
        <Button size="sm" variant="outline">Fit</Button>
        <Metadata>100%</Metadata>
      </DiagramZoomBar>
      <DiagramZoomBox mermaid className="p-4">
        <SampleDiagram />
      </DiagramZoomBox>
    </Stack>
  ),
};

export const EmptyState: Story = {
  args: {
    state: 'empty',
    heldHeight: 240,
  },
  render: (args) => (
    <DiagramFrame {...args}>
      <DiagramState role="status">No relations recorded for this entity</DiagramState>
    </DiagramFrame>
  ),
};

export const LoadingState: Story = {
  args: {
    state: 'loading',
    heldHeight: 240,
  },
  render: (args) => (
    <DiagramFrame {...args}>
      <DiagramLoader label="Drawing diagram" />
    </DiagramFrame>
  ),
};

export const Swatches: Story = {
  render: () => (
    <Stack row wrap gap={3} align="center">
      {[
        { label: 'Ink', background: 'var(--text)' },
        { label: 'Secondary', background: 'var(--text-secondary)' },
        { label: 'Architecture', background: 'var(--facet-arch)' },
        { label: 'Code', background: 'var(--facet-code)' },
        { label: 'Process', background: 'var(--facet-proc)' },
        { label: 'Key', background: 'var(--facet-key)' },
        { label: 'Attention', background: 'var(--facet-risk)' },
      ].map((swatch) => (
        <Stack key={swatch.label} row gap={1.5} align="center">
          <ColourSwatch
            background={swatch.background}
            aria-label={swatch.label}
            className="inline-block size-5 rounded-[var(--radius-badge)] border border-line"
          />
          <Metadata>{swatch.label}</Metadata>
        </Stack>
      ))}
    </Stack>
  ),
};
