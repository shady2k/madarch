/**
 * A file's card (ALX-3062): the text of a file is a surface of its own inside the page, never a paragraph of it — a
 * bordered card with a 40px header that holds the view's switch, the file's kind and size, and the file's actions, and a
 * body inset from the card's edge. The parts carry the styling so a page composes the card instead of drawing one.
 */
import { forwardRef, type HTMLAttributes } from 'react';
import { cn } from '@/lib/utils.js';

export const FileCard = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function FileCard({ className, ...props }, ref) {
  return <div ref={ref} className={cn('file-text-card', className)} {...props} />;
});

export const FileCardHeader = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function FileCardHeader({ className, ...props }, ref) {
  return <div ref={ref} className={cn('file-text-head', className)} {...props} />;
});

/** The file's actions at the header's end: the controls stay a row of one height, wrapping only on a narrow page. */
export const FileCardActions = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement>>(function FileCardActions({ className, ...props }, ref) {
  return <div ref={ref} className={cn('file-text-actions flex flex-wrap items-center gap-2', className)} {...props} />;
});

export const FileCardBody = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { readonly source?: boolean }>(function FileCardBody({ source = false, className, ...props }, ref) {
  return <div ref={ref} className={cn('file-text-body', source && 'file-text-body-source', className)} {...props} />;
});
