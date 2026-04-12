"use client";

import React from "react";
import { Star } from "lucide-react";
import { cn } from "@/lib/utils";

interface StarRatingProps {
  rating: number;
  setRating: (rating: number) => void;
}

export function StarRating({ rating, setRating }: StarRatingProps) {
  return (
    <div role="group" aria-label="Star rating">
      {[...Array(5)].map((_, index) => {
        const starValue = index + 1;
        const isActive = starValue <= rating;
        return (
          <button
            key={starValue}
            type="button"
            onClick={() => setRating(starValue)}
            aria-label={`Rate ${starValue} ${starValue === 1 ? "star" : "stars"} out of 5`}
            aria-pressed={isActive}
            className="p-1 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 rounded-sm"
          >
            <Star
              className={cn(
                "w-8 h-8 transition-colors",
                isActive
                  ? "fill-warning text-warning"
                  : "fill-transparent text-muted-foreground/30 hover:text-warning/50",
              )}
            />
          </button>
        );
      })}
    </div>
  );
}
