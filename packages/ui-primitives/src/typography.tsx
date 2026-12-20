import { forwardRef, type HTMLAttributes } from "react";
import { spaceClasses, type SpaceAround } from "./spacing.ts";
import { cn, flags } from "./utils.ts";

export const PageSection = forwardRef<HTMLElement, HTMLAttributes<HTMLElement> & { unstyled?: boolean }>(
  function PageSection({ className, unstyled = false, ...props }, ref) {
    return <section ref={ref} {...(unstyled ? {} : { className: cn("min-w-0", className) })} {...props} />;
  },
);

export function PageHeader({ className, ...props }: HTMLAttributes<HTMLElement>) {
  return <header className={cn("mb-6", className)} {...props} />;
}

export function PageHeadline({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("page-headline", className)} {...props} />;
}

export function PageTitle({ className, ...props }: HTMLAttributes<HTMLHeadingElement>) {
  return <h1 className={cn("text-title [font-family:var(--font-serif)]", className)} {...props} />;
}

export function PageHeading({
  path,
  children,
  className,
  ...props
}: HTMLAttributes<HTMLDivElement> & { readonly path?: string }) {
  return (
    <div className={cn("page-heading", className)} {...props}>
      {children}
      {path === undefined ? null : (
        <Metadata className="page-path" data-testid="page-path">
          {path}
        </Metadata>
      )}
    </div>
  );
}

export function SectionTitle({
  narrow = false,
  capitalize = false,
  className,
  ...props
}: HTMLAttributes<HTMLHeadingElement> & { narrow?: boolean; capitalize?: boolean }) {
  return (
    <h2
      className={cn(
        "text-h2 [font-family:var(--font-serif)]",
        narrow && "min-w-0",
        capitalize && "first-letter:uppercase",
        className,
      )}
      {...props}
    />
  );
}

export function SmallTitle({
  small = false,
  emphasis = false,
  className,
  ...props
}: HTMLAttributes<HTMLHeadingElement> & { small?: boolean; emphasis?: boolean }) {
  return (
    <h3
      className={cn("[font-family:var(--font-serif)]", small && "text-small", emphasis && "font-medium", className)}
      {...props}
    />
  );
}

export function Paragraph({
  tone,
  small = false,
  space,
  wrap,
  className,
  ...props
}: HTMLAttributes<HTMLParagraphElement> & {
  readonly tone?: "secondary" | "muted";
  readonly small?: boolean;
  readonly space?: SpaceAround;
  readonly wrap?: "anywhere";
}) {
  return (
    <p
      className={cn(
        "text-body",
        flags([
          [small, "text-small"],
          [tone === "secondary", "text-secondary"],
          [tone === "muted", "text-muted"],
          [wrap === "anywhere", "wrap-anywhere"],
        ]),
        spaceClasses(space),
        className,
      )}
      {...props}
    />
  );
}

export function Metadata({ className, ...props }: HTMLAttributes<HTMLSpanElement>) {
  return <span className={cn("text-meta text-muted", className)} {...props} />;
}

interface TextProps extends HTMLAttributes<HTMLSpanElement> {
  readonly muted?: boolean;
  readonly emphasis?: boolean;
  readonly secondary?: boolean;
  readonly small?: boolean;
  readonly block?: boolean;
  readonly mono?: boolean;
  readonly breakAll?: boolean;
  readonly breakWords?: boolean;
  readonly grow?: boolean;
  readonly shrinkable?: boolean;
  readonly fixed?: boolean;
  readonly tabular?: boolean;
  readonly pushed?: boolean;
  readonly space?: SpaceAround;
}

export function Text({
  muted,
  emphasis,
  secondary,
  small,
  block,
  mono,
  breakAll,
  breakWords,
  grow,
  shrinkable,
  fixed,
  tabular,
  pushed,
  space,
  className,
  ...props
}: TextProps) {
  const classes = cn(
    flags([
      [muted, "text-muted"],
      [emphasis, "font-medium"],
      [secondary, "text-small text-secondary"],
      [small, "text-small"],
      [block, "block"],
      [mono, "font-mono"],
      [breakAll, "break-all"],
      [breakWords, "break-words"],
      [grow, "min-w-0 flex-1"],
      [shrinkable, "min-w-0"],
      [fixed, "shrink-0"],
      [tabular, "tabular-nums"],
      [pushed, "ml-auto"],
    ]),
    spaceClasses(space),
    className,
  );
  return <span {...(classes === "" ? {} : { className: classes })} {...props} />;
}
