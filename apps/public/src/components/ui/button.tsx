import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { Loader2 } from "lucide-react"

import { cn } from '@/lib/utils';

/**
 * Disabled treatment for the two FILLED variants — same as
 * packages/ui's Button. Fading coral to 50% left white text at ~2.2:1, which
 * reads as a broken button on the capture surface; a muted fill reads as "not
 * yet". A loading button (`aria-busy`) keeps its fill: it is working.
 */
const FILLED_DISABLED =
  "[&:disabled:not([aria-busy=true])]:bg-muted [&:disabled:not([aria-busy=true])]:text-muted-foreground [&:disabled:not([aria-busy=true])]:shadow-none [&:disabled:not([aria-busy=true])]:opacity-100"

const buttonVariants = cva(
  "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-xl text-sm font-medium ring-offset-background transition-all duration-200 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 aria-busy:opacity-100 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        default: cn(
          "bg-primary text-primary-foreground shadow-lg shadow-primary/25 hover:shadow-xl hover:shadow-primary/30 hover:-translate-y-0.5 active:translate-y-0 active:shadow-md",
          FILLED_DISABLED,
        ),
        destructive: cn(
          "bg-destructive text-destructive-foreground shadow-lg shadow-destructive/25 hover:shadow-xl hover:shadow-destructive/30 hover:-translate-y-0.5 active:translate-y-0",
          FILLED_DISABLED,
        ),
        outline:
          "border-2 border-input bg-background hover:bg-primary/5 hover:border-primary/50 hover:text-foreground",
        secondary:
          "bg-secondary text-secondary-foreground shadow-xs hover:bg-secondary/80 hover:-translate-y-0.5 active:translate-y-0",
        ghost: "hover:bg-primary/10 hover:text-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        default: "h-12 px-6 py-3",
        sm: "h-10 px-4",
        lg: "h-14 px-8",
        icon: "h-12 w-12",
        xl: "h-14 rounded-lg px-10 text-lg font-semibold shadow-md hover:shadow-lg",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
  VariantProps<typeof buttonVariants> {
  asChild?: boolean
  isLoading?: boolean
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, isLoading, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"

    const content = asChild ? (
      props.children
    ) : (
      <>
        {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
        {props.children}
      </>
    )

    return (
      <Comp
        {...props}
        className={cn(buttonVariants({ variant, size }), className)}
        ref={ref}
        // After the spread: `{...props}` used to come last, so its own
        // `disabled` overwrote this and a loading button stayed clickable.
        disabled={isLoading || props.disabled}
        aria-busy={isLoading || undefined}
      >
        {content}
      </Comp>
    )
  }
)
Button.displayName = "Button"

/**
 * `buttonVariants` is exported for .astro call sites.
 *
 * `<Button asChild>` does NOT work from an .astro file: Astro hands children to
 * a React component as an opaque slot wrapper rather than a React element, so
 * Radix's `Slot` finds nothing to clone and renders the raw child with none of
 * the button classes merged in. Every hero/CTA link on the marketing pages came
 * out as unstyled body text that way. From .astro, style the anchor directly:
 *
 *   <a href="/login" class={cn(buttonVariants({ size: 'lg' }), 'px-8')}>…</a>
 *
 * `asChild` remains correct in .tsx, where the child really is a React element.
 */
export { Button, buttonVariants }
