import { Skeleton } from "@vox-pop/ui/components/ui/skeleton";
import { WorkspaceLayout } from "@/components/layout/WorkspaceLayout";

/**
 * Global loading state for the dashboard route group.
 * Matches the 2-pane shell every dashboard tab now uses.
 */
export default function Loading() {
  return (
    <WorkspaceLayout
      activeMobilePane="list"
      listPane={
        <div className="h-full flex flex-col bg-background">
          <div className="h-16 px-4 border-b border-border flex items-center justify-between sticky top-0 bg-background/95 backdrop-blur z-10">
            <div className="space-y-1 w-full">
              <Skeleton className="h-4 w-1/3" />
              <Skeleton className="h-3 w-1/4" />
            </div>
          </div>
          <div className="flex-1 overflow-y-auto space-y-px p-1">
            {[1, 2, 3, 4, 5, 6, 7, 8].map((i) => (
              <div key={i} className="px-3 py-3 border-b border-border/50 flex items-center gap-3">
                <Skeleton className="h-9 w-9 rounded-full flex-shrink-0" />
                <div className="flex-1 space-y-2">
                  <div className="flex justify-between items-center">
                    <Skeleton className="h-4 w-1/2" />
                    <Skeleton className="h-3 w-12" />
                  </div>
                  <div className="flex gap-2">
                    <Skeleton className="h-3 w-16" />
                    <Skeleton className="h-3 w-16" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      }
      detailPane={
        <div className="h-full flex flex-col bg-background">
          <div className="p-6 space-y-6">
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <Skeleton className="h-12 w-12 rounded-full" />
                <div className="space-y-2 flex-1">
                  <Skeleton className="h-5 w-1/4" />
                  <Skeleton className="h-4 w-1/3" />
                </div>
              </div>
              <Skeleton className="h-24 w-full rounded-xl" />
            </div>
            <div className="space-y-4">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-48 w-full rounded-xl" />
            </div>
          </div>
        </div>
      }
    />
  );
}
