import * as React from 'react';
import { META_LABEL_CLASS } from '@vox-pop/design-tokens/classes';

import { cn } from '../../lib/utils';

export { META_LABEL_CLASS };

/**
 * Small uppercase meta text: section labels in the detail panes, status
 * badges, eyebrows, footer and player captions.
 *
 * The face and tracking follow the register the label sits in, so callers
 * never choose them:
 * - workspace and capture: Arvo bold, `tracking-label` (0.08em);
 * - `.theme-editorial`: Arvo bold, `tracking-meta` (0.12em);
 * - `.register-marketing`: Courier Prime (`font-mono`, regular weight), `tracking-meta`.
 *
 * The register switch is a descendant selector on the scope class
 * (`[.register-marketing_&]:font-mono`), so one component renders correctly on
 * every surface without a prop. The class string itself lives in
 * `@vox-pop/design-tokens/classes`, shared with brand-ui's `EditorialMeta`.
 */

const SIZE = {
    xs: 'text-xs',
    '2xs': 'text-2xs',
} as const;

type MetaLabelProps<T extends React.ElementType> = {
    as?: T;
    size?: keyof typeof SIZE;
    className?: string;
    children?: React.ReactNode;
} & Omit<React.ComponentPropsWithoutRef<T>, 'as' | 'className' | 'children'>;

export function MetaLabel<T extends React.ElementType = 'span'>({
    as,
    size = 'xs',
    className,
    children,
    ...rest
}: MetaLabelProps<T>) {
    const Component = (as || 'span') as React.ElementType;
    return (
        <Component className={cn(META_LABEL_CLASS, SIZE[size], 'text-muted-foreground', className)} {...rest}>
            {children}
        </Component>
    );
}
