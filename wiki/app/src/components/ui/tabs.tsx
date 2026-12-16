/**
 * The shadcn/ui Tabs shape, themed with the wiki's design tokens. Radix
 * supplies selection, panel relationships, and roving keyboard focus.
 */
import { forwardRef, type ComponentProps, type ReactElement } from 'react';
import * as TabsPrimitive from '@radix-ui/react-tabs';
import { cn } from '@/lib/utils.js';

export const Tabs = TabsPrimitive.Root;

export const TabsList = forwardRef<
  HTMLDivElement,
  ComponentProps<typeof TabsPrimitive.List>
>(function TabsList({ className, ...props }, ref): ReactElement {
  return (
    <TabsPrimitive.List
      ref={ref}
      className={cn(
        'ui-tabs-list inline-flex max-w-full flex-wrap items-center gap-1 border-b border-line text-secondary',
        className,
      )}
      {...props}
    />
  );
});

export const TabsTrigger = forwardRef<
  HTMLButtonElement,
  ComponentProps<typeof TabsPrimitive.Trigger>
>(function TabsTrigger({ className, ...props }, ref): ReactElement {
  return (
    <TabsPrimitive.Trigger
      ref={ref}
      className={cn(
        'ui-tabs-trigger -mb-px inline-flex min-h-[var(--control-compact)] items-center justify-center whitespace-nowrap rounded-t-[var(--radius-row)] border-b-2 border-transparent px-3 py-2 text-small font-medium outline-none transition-colors duration-150 motion-reduce:transition-none',
        'hover:enabled:bg-[var(--surface-hover)] hover:enabled:text-ink focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-inset',
        'data-[state=active]:border-ink data-[state=active]:font-semibold data-[state=active]:text-ink disabled:cursor-not-allowed disabled:opacity-50',
        className,
      )}
      {...props}
    />
  );
});

export const TabsContent = forwardRef<
  HTMLDivElement,
  ComponentProps<typeof TabsPrimitive.Content>
>(function TabsContent({ className, ...props }, ref): ReactElement {
  return (
    <TabsPrimitive.Content
      ref={ref}
      className={cn(
        'ui-tabs-content mt-3 min-w-0 outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-page',
        className,
      )}
      {...props}
    />
  );
});
