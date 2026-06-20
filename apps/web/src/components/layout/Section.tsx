import * as React from "react"
import { cn } from '@vox-pop/ui/lib/utils';

const variantStyles = {
  default: "",
  muted: "bg-muted/30",
  card: "bg-card/30",
} as const;

interface SectionProps extends React.HTMLAttributes<HTMLElement> {
  variant?: keyof typeof variantStyles;
  border?: boolean;
}

const Section = React.forwardRef<HTMLElement, SectionProps>(
  ({ className, variant = 'default', border = false, ...props }, ref) => (
    <section
      ref={ref}
      className={cn(
        "py-16 md:py-24",
        variantStyles[variant],
        border && "border-t border-border",
        className
      )}
      {...props}
    />
  )
)
Section.displayName = "Section"

export { Section }
