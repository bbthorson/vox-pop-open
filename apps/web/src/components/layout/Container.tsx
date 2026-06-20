import * as React from "react"

import { cn } from '@vox-pop/ui/lib/utils';

const sizeMap = {
  sm: "max-w-2xl",
  md: "max-w-4xl",
  lg: "max-w-6xl",
  xl: "max-w-7xl",
  full: "max-w-full",
} as const;

interface ContainerProps extends React.HTMLAttributes<HTMLDivElement> {
  size?: keyof typeof sizeMap;
}

const Container = React.forwardRef<HTMLDivElement, ContainerProps>(
  ({ className, size = 'lg', ...props }, ref) => (
    <div
      ref={ref}
      className={cn(
        "mx-auto w-full px-6 md:px-8",
        sizeMap[size],
        className
      )}
      {...props}
    />
  )
)
Container.displayName = "Container"

export { Container }
