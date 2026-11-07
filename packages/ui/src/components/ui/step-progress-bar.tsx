'use client';

import * as React from 'react';
import { motion } from 'framer-motion';
import { cn } from '../../lib/utils';

interface StepProgressBarProps {
  value: number; // 0 to 100
  className?: string;
  'aria-label'?: string;
}

/**
 * A thin coral progress bar pinned to the top edge of its (relative) parent,
 * for multi-step flows such as onboarding. `value` runs 0-100.
 */
export function StepProgressBar({ value, className, 'aria-label': ariaLabel }: StepProgressBarProps) {
  return (
    <div
      role="progressbar"
      aria-valuenow={Math.round(value)}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label={ariaLabel || "Progress"}
      className={cn("absolute top-0 left-0 h-1 bg-primary/20 w-full z-10", className)}
    >
      <motion.div
        className="h-full bg-primary"
        initial={false}
        animate={{ width: `${value}%` }}
        transition={{ duration: 0.3, ease: "easeInOut" }}
      />
    </div>
  );
}
