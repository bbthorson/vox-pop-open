import * as React from "react"
import { Slot } from "@radix-ui/react-slot"
import { cva, type VariantProps } from "class-variance-authority"
import { Loader2 } from "lucide-react"

import { cn } from '../../lib/utils';

/**
 * Disabled treatment for the two FILLED variants. Fading a coral or red fill to
 * 50% left white text at ~2.2:1, which WCAG exempts for disabled controls but
 * which reads as a broken button on the capture surface. A quiet muted fill
 * (muted-foreground on muted, 5.4:1+) reads as "not yet" instead. A loading
 * button (`aria-busy`) is disabled too, but keeps its fill: it is working, not
 * unavailable.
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

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
  VariantProps<typeof buttonVariants> {
  asChild?: boolean
  isLoading?: boolean
}

/**
 * The shared action control. Pinned to `rounded-xl` so it stays a rounded
 * control in every register — never square it off to match a squared plate
 * under `.register-marketing`.
 *
 * `variant`: default (coral), destructive, outline, secondary, ghost, link.
 * `size`: sm (40px), default (48px), lg (56px), xl, icon. `isLoading` shows a
 * spinner, disables the button and marks it `aria-busy`; `asChild` renders the
 * child element instead of a `<button>`.
 */
const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, isLoading, ...props }, ref) => {
    const Comp = asChild ? Slot : "button"

    // If asChild is true, we cannot render the Loader2 component side-by-side with children
    // because Slot expects a single child.
    // If isLoading is passed with asChild, we should probably warn or handle it differently,
    // but for now we'll ensure Slot only receives children.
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
        // `disabled` (usually undefined) overwrote this and a loading button
        // stayed clickable.
        disabled={isLoading || props.disabled}
        aria-busy={isLoading || undefined}
      >
        {content}
      </Comp>
    )
  }
)
Button.displayName = "Button"

export { Button, buttonVariants }
