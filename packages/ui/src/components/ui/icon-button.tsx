import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '../../lib/utils';

/**
 * A square, ghost, icon-only button.
 *
 * The dashboard's detail panes hand-rolled this a dozen times (`p-1.5 rounded
 * hover:bg-accent …`), at three different sizes, and every copy filled with the
 * raw `--accent` gold on hover — the D7 contrast trap `specs/design-system.md`
 * §7 documents. One primitive gives them one hit area, one tint and one focus
 * ring.
 *
 * `aria-label` is required by the type: an icon is not an accessible name.
 * Icon size is set here (`[&_svg]:size-*`), so callers pass a bare icon.
 */
const iconButtonVariants = cva(
    [
        'inline-flex shrink-0 cursor-pointer items-center justify-center rounded-lg',
        'text-muted-foreground transition-colors hover:bg-primary/10 hover:text-foreground',
        'focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
        'disabled:pointer-events-none disabled:opacity-50',
        '[&_svg]:pointer-events-none [&_svg]:shrink-0',
    ].join(' '),
    {
        variants: {
            size: {
                /** 32px. The one panel headers use (`h-12` bar). */
                sm: 'h-8 w-8 [&_svg]:size-4',
                /** 40px. Standalone, or where the icon is the page's main action. */
                md: 'h-10 w-10 [&_svg]:size-5',
            },
        },
        defaultVariants: { size: 'sm' },
    },
);

export interface IconButtonProps
    extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'>,
        VariantProps<typeof iconButtonVariants> {
    'aria-label': string;
}

const IconButton = React.forwardRef<HTMLButtonElement, IconButtonProps>(
    ({ className, size, type = 'button', ...props }, ref) => (
        <button ref={ref} type={type} className={cn(iconButtonVariants({ size }), className)} {...props} />
    ),
);
IconButton.displayName = 'IconButton';

export { IconButton, iconButtonVariants };
