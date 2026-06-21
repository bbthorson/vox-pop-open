import { Skeleton } from "@vox-pop/ui/components/ui/skeleton";

/**
 * Loading state for the (focus) route group (settings, new prompt, onboarding).
 *
 * Focus pages live in their own route group, so navigating in from the
 * dashboard crosses a layout boundary and re-runs the server auth gate — without
 * a loading.tsx that meant a blank pause. This single-column skeleton matches
 * the focus pages' centered, chrome-less layout so the transition feels instant.
 */
export default function Loading() {
  return (
    <div className="w-full max-w-lg mx-auto px-4 py-8 space-y-8">
      {/* Heading */}
      <div className="space-y-2 text-center">
        <Skeleton className="h-7 w-40 mx-auto" />
        <Skeleton className="h-4 w-64 mx-auto" />
      </div>
      {/* Content card */}
      <div className="rounded-xl border border-border bg-card/50 p-5 space-y-4">
        <Skeleton className="h-16 w-16 rounded-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-24 w-full rounded-lg" />
        <Skeleton className="h-10 w-full" />
      </div>
    </div>
  );
}
