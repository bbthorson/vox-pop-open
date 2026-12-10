import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"

import { cn } from "../../lib/utils"

const inputVariants = cva(
  "flex w-full border border-input bg-background ring-offset-background file:border-0 file:bg-transparent file:text-sm file:font-medium placeholder:text-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      size: {
        default: "h-12 rounded-xl px-4 py-3 text-base md:text-sm", // text-base on mobile prevents iOS zoom on focus
        sm: "h-9 rounded-xl px-3 text-sm",
        // Softening the boundary and the focus ring here used to undo both
        // affordances: `border-muted-foreground/20` measured 1.32 and
        // `ring-primary/30` measured 1.58, against the 3:1 WCAG 1.4.11 asks of
        // a control edge and a focus indicator. The base `border-input` (3.47)
        // and `ring-ring` (4.85) are inherited instead — this variant is about
        // being larger and calmer, which is the height and the radius, not an
        // invisible outline.
        focus: "h-14 rounded-xl text-lg px-4 shadow-xs",
      },
    },
    defaultVariants: {
      size: "default",
    },
  }
)

export interface InputProps
  extends Omit<React.InputHTMLAttributes<HTMLInputElement>, "size">,
    VariantProps<typeof inputVariants> {}

/**
 * The text field. `size`: sm (36px), default (48px; 16px text below md so iOS
 * does not zoom on focus), focus (56px, for single-field moments like phone
 * entry and OTP). Bordered with `--input`, the control-boundary token.
 */
const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ className, type, size, ...props }, ref) => {
    return (
      <input
        type={type}
        className={cn(inputVariants({ size }), className)}
        ref={ref}
        {...props}
      />
    )
  }
)
Input.displayName = "Input"

export { Input }
