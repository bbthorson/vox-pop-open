'use client';

import { useEffect, useState, memo, useCallback, useRef, useMemo } from 'react';

import Link from 'next/link';
import { useQueryClient } from '@tanstack/react-query';

import { formatDistanceToNow } from 'date-fns';

import { MessageSquare, Plus, MoreVertical, Archive, Trash, ArchiveRestore, Loader2 } from 'lucide-react';

import { PromptView, ProfileView } from 'shared/types';

import { cn } from '@/lib/utils';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';

import { Button } from '@/components/ui/button';

import { EmptyState } from '@/components/ui/EmptyState';
import { DotMark } from '@/components/public/dots/DotMark';
import { PanelHeader } from '@/components/layout/PanelHeader';
import { TIMING } from '@/config/timing';
import { useDashboardSearch } from '@/contexts/DashboardSearchContext';

import { toast } from 'sonner';

import {

  DropdownMenu,

  DropdownMenuContent,

  DropdownMenuItem,

  DropdownMenuTrigger,

} from '@/components/ui/dropdown-menu';

import {

  Dialog,

  DialogContent,

  DialogDescription,

  DialogFooter,

  DialogHeader,

  DialogTitle,

} from '@/components/ui/dialog';

import {

  db,

  onSnapshot,

  collection,

  query,

  where,

  orderBy,

  limit,

  DocumentSnapshot

} from '@/lib/firebase/client';



interface RecentPromptsListClientProps {

  userId: string;

  selectedPromptId?: string;

  initialPrompts: PromptView[];

  onSelectPrompt?: (promptId: string) => void;

}


/**
 * Helper to convert a Firestore doc to a PromptView.
 * This is extracted to be reused in the incremental update logic.
 */
const mapDocToView = (docSnap: DocumentSnapshot, userId: string): PromptView | null => {
  const data = docSnap.data();
  if (!data) return null;

  // Handle timestamp conversion
  let createdAt = new Date();
  if (data.createdAt && typeof data.createdAt.toDate === 'function') {
    createdAt = data.createdAt.toDate();
  } else if (data.createdAt instanceof Date) {
    createdAt = data.createdAt;
  } else if (data.createdAt && data.createdAt.seconds) {
    createdAt = new Date(data.createdAt.seconds * 1000);
  }

  return {
    record: {
      ...data,
      id: docSnap.id,
      createdAt,
      authorId: data.authorId || userId,
      title: data.title || '',
      audioUrl: data.audioUrl || '',
      status: data.status || 'live',
    },
    author: { id: userId } as unknown as ProfileView, // Author is the current user in this context
    replyCount: data.replyCount || 0,
    likeCount: data.likeCount || 0,
    visibility: data.status === 'archived' ? 'archived' : 'public',
  } as PromptView;
};


export function RecentPromptsListClient({ userId, selectedPromptId, initialPrompts, onSelectPrompt }: RecentPromptsListClientProps) {

  const [prompts, setPrompts] = useState<PromptView[]>(initialPrompts);
  const [filter, setFilter] = useState<'all' | 'live' | 'archived'>('all');
  const { searchQuery } = useDashboardSearch();
  const queryClient = useQueryClient();
  const { user: authUser, loading: authLoading, authenticatedApi } = useAuth();

  // Prefetch replies into TanStack cache on hover for instant transitions
  const handlePrefetchReplies = useCallback((promptId: string) => {
    queryClient.prefetchQuery({
      queryKey: ['replies', promptId, false],
      queryFn: async () => {
        const data = await authenticatedApi.get<{ replies: unknown[] }>(`/replies?promptId=${promptId}`);
        return data.replies;
      },
      staleTime: TIMING.STALE_TIME.REPLIES_PREFETCH, // Don't re-prefetch within 30s
    });
  }, [queryClient, authenticatedApi]);


  const [isDeleting, setIsDeleting] = useState(false);

  const [promptToDelete, setPromptToDelete] = useState<PromptView | null>(null);

  // ⚡ Bolt Optimization: Use a cache to store stable PromptView objects.
  // This prevents recreating all objects on every snapshot update, enabling
  // React.memo in the list item to skip re-renders for unchanged items.
  const promptsCacheRef = useRef<Map<string, PromptView>>(
    new Map(initialPrompts.map(p => [p.record.id, p]))
  );


  // Set up real-time listener for the user's prompts
  // Guard: wait for client Firebase Auth to resolve so the Firestore SDK has
  // a valid ID token. Without this, onSnapshot fires before the client auth
  // state is hydrated, and Firestore security rules reject with permission-denied.

  useEffect(() => {

    if (!userId || !db || authLoading || !authUser) return;



    // Same query as in promptService.getPromptsForUser (but client-side)

    // Needs composite index: authorId ASC, createdAt DESC

    const q = query(

      collection(db, 'prompts'),

      where('authorId', '==', userId),

      where('status', 'in', ['live', 'archived']), // Filter out deleted prompts

      orderBy('createdAt', 'desc'),

      limit(20)

    );



    const unsubscribe = onSnapshot(q, (snapshot) => {
      // ⚡ Bolt Optimization: Use docChanges() to incrementally update the cache.
      const changes = snapshot.docChanges();

      // If we have changes, update the cache.
      // Note: On first load (or cache recovery), 'changes' will contain all docs as 'added'.
      // If no changes, we don't need to do anything, but 'onSnapshot' usually implies something happened
      // or it's the initial sync.

      if (changes.length > 0) {
        changes.forEach(change => {
          if (change.type === 'removed') {
            promptsCacheRef.current.delete(change.doc.id);
          } else {
            // added or modified
            const view = mapDocToView(change.doc, userId);
            if (view) {
              promptsCacheRef.current.set(change.doc.id, view);
            }
          }
        });
      }

      // Reconstruct the array from snapshot.docs to ensure correct order
      // (snapshot.docs respects the query order: createdAt desc)
      const updatedPrompts = snapshot.docs.map(doc => {
        // If for some reason cache is missing (shouldn't happen due to change processing above),
        // fallback to creating it.
        let view = promptsCacheRef.current.get(doc.id);
        if (!view) {
          view = mapDocToView(doc, userId)!;
          if (view) promptsCacheRef.current.set(doc.id, view);
        }
        return view;
      }).filter(Boolean) as PromptView[];

      setPrompts(updatedPrompts);

      // Sync into React Query cache so useDashboardData can resolve activePrompt
      // without firing its own API request. onSnapshot is the single source of truth
      // for the prompts list; useDashboardData reads from this cache.
      queryClient.setQueryData(['prompts', ''], {
        pages: [{ data: updatedPrompts, nextCursor: null }],
        pageParams: [undefined],
      });

    }, (error) => {

      console.error("Error listening to prompts:", error);

    });



    return () => unsubscribe();

  }, [userId, authLoading, authUser, queryClient]);



  const handleStatusUpdate = useCallback(async (promptId: string, newStatus: 'live' | 'archived') => {

    try {

      await authenticatedApi.patch(`/prompts/${promptId}/status`, { status: newStatus });



      toast.success(newStatus === 'archived' ? 'Prompt archived' : 'Prompt restored');

    } catch (error) {

      console.error('Status update error:', error);

      toast.error('Failed to update prompt status');

    }

  }, [authenticatedApi]);



  const handleDeleteClick = useCallback((p: PromptView) => {
    setPromptToDelete(p);
  }, []);

  const handleDelete = async () => {
    if (!promptToDelete) return;

    setIsDeleting(true);
    try {
      await authenticatedApi.delete(`/prompts/${promptToDelete.record.id}`);

      toast.success('Prompt deleted');
      setPromptToDelete(null);
    } catch (error) {
      console.error('Delete error:', error);
      toast.error('Failed to delete prompt');
    } finally {
      setIsDeleting(false);
    }
  };

  // Client-side filtering
  // ⚡ Bolt Optimization: usage of useMemo ensures that filtering logic only re-runs
  // when the 'prompts' array or 'filter' state actually changes. This prevents
  // unnecessary iteration on every render (e.g., when parent re-renders or other props change).
  const filteredPrompts = useMemo(() => {
    const query = searchQuery.toLowerCase().trim();
    return prompts.filter(p => {
      // Hide inbox from general list as it has its own button
      if (p.record.id === `inbox_${userId}`) return false;
      if (filter !== 'all' && p.record.status !== filter) return false;
      if (query) {
        const title = (p.record.title || '').toLowerCase();
        if (!title.includes(query)) return false;
      }
      return true;
    });
  }, [prompts, filter, userId, searchQuery]);

  // Only show empty state if we really have no prompts AND (optionally) check filter
  // But we always want to show the layout with the Inbox button now.
  // So we move the empty state check inside the render or handle it differently.
  // Actually, let's keep the structure but ensure Inbox is always visible.

  // if (prompts.length === 0) ... // Removed early return to allow Inbox button render

  return (
    <div className="flex flex-col h-full" data-testid="prompt-list-container">
      {/* Filter Header */}
      <PanelHeader title="Prompts" right={
        <div className="flex items-center gap-1">
          {(['all', 'live', 'archived'] as const).map((f) => (
            <button
              type="button"
              key={f}
              onClick={() => setFilter(f)}
              aria-pressed={filter === f}
              className={cn(
                "px-2 py-0.5 rounded text-xs font-medium transition-colors capitalize",
                filter === f
                  ? "bg-primary text-primary-foreground"
                  : "text-muted-foreground hover:bg-accent hover:text-foreground"
              )}
            >
              {f}
            </button>
          ))}
        </div>
      } />

      <div className="flex-1 overflow-y-auto">
        {prompts.length === 0 && filteredPrompts.length === 0 ? (
          <div className="p-8 flex flex-col items-center justify-center h-full text-center gap-5">
            {/* DotPair ornament — subtle nod to the two-dots brand without
                pulling editorial typography into the workspace register. */}
            <div
              className="flex items-center gap-2 opacity-60"
              aria-hidden="true"
            >
              <DotMark
                variant="ring"
                tone="primary"
                size={28}
                className="shadow-none"
              />
              <div className="h-px w-5 bg-border" />
              <DotMark
                variant="ring"
                tone="accent-warm"
                size={28}
                className="shadow-none"
              />
            </div>
            <div className="space-y-1.5 max-w-[18rem]">
              <h3 className="font-heading font-bold text-base text-foreground">
                No prompts yet
              </h3>
              <p className="text-sm text-muted-foreground leading-relaxed">
                Record a prompt and share the link — audio replies will land
                here as your listeners tap in.
              </p>
            </div>
            <Button asChild size="sm">
              <Link href="/dashboard/new">
                <Plus className="mr-2 h-4 w-4" />
                Create your first prompt
              </Link>
            </Button>
          </div>
        ) : (
          <div className="space-y-px">
            {filteredPrompts.length === 0 ? (
              <EmptyState
                icon={MessageSquare}
                title={`No ${filter} prompts`}
                description={`You don't have any ${filter} prompts right now.`}
                className="py-8"
              />
            ) : (
              filteredPrompts.map((prompt) => (
                <RecentPromptItem
                  key={prompt.record.id}
                  prompt={prompt}
                  isSelected={selectedPromptId === prompt.record.id}
                  onStatusUpdate={handleStatusUpdate}
                  onDeleteClick={handleDeleteClick}
                  onPrefetch={handlePrefetchReplies}
                  onSelectPrompt={onSelectPrompt}
                />
              ))
            )}
          </div>
        )}
      </div>

      <Dialog open={!!promptToDelete} onOpenChange={(open) => !open && setPromptToDelete(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete Prompt</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete &quot;{promptToDelete?.record?.title}&quot;? This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setPromptToDelete(null)} disabled={isDeleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={isDeleting}>
              {isDeleting ? (
                <>
                  <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                  Deleting...
                </>
              ) : (
                'Delete'
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>


  );

}



interface RecentPromptItemProps {

  prompt: PromptView;

  isSelected: boolean;

  onStatusUpdate: (id: string, status: 'live' | 'archived') => void;

  onDeleteClick: (prompt: PromptView) => void;

  onPrefetch: (promptId: string) => void;

  onSelectPrompt?: (promptId: string) => void;

}



const RecentPromptItem = memo(function RecentPromptItem({
  prompt,
  isSelected,
  onStatusUpdate,
  onDeleteClick,
  onPrefetch,
  onSelectPrompt
}: RecentPromptItemProps) {
  const isLive = prompt.record.status === 'live';

  return (
    <div
      className="relative group border-b border-border/50 last:border-0"
      data-testid={`prompt-item-${prompt.record.id}`}
      onMouseEnter={() => onPrefetch(prompt.record.id)}
    >
      <Link
        href={`/dashboard?promptId=${prompt.record.id}`}
        onClick={(e) => {
          if (onSelectPrompt) {
            e.preventDefault();
            onSelectPrompt(prompt.record.id);
          }
        }}
        className={cn(
          "block w-full text-left px-3 py-2.5 transition-all duration-200 border-l-2",
          isSelected
            ? "bg-accent/50 border-l-primary"
            : "hover:bg-accent/30 border-l-transparent hover:border-l-primary/30"
        )}
      >
        <div className="flex items-center justify-between gap-2 mb-0.5">
          <h3
            data-testid={`prompt-item-title-${prompt.record.id}`}
            className={cn(
              "font-medium line-clamp-1 pr-6 text-sm min-w-0",
              isSelected ? "text-foreground" : "text-foreground/90"
            )}
          >
            {prompt.record.title}
          </h3>
          <span className="text-xs text-muted-foreground whitespace-nowrap flex-shrink-0">
            {prompt.record.createdAt ? formatDistanceToNow(prompt.record.createdAt, { addSuffix: true }) : ''}
          </span>
        </div>

        <div className="flex items-center gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <MessageSquare className="h-3 w-3" />
            {prompt.replyCount || 0}
          </span>
          {/* Status Dot */}
          <span className={cn(
            "flex items-center gap-1",
            isLive ? "text-success" : "text-muted-foreground"
          )}>
            <span className={cn(
              "h-1.5 w-1.5 rounded-full",
              isLive ? "bg-success" : "bg-muted-foreground/40"
            )} />
            {isLive ? 'Live' : 'Archived'}
          </span>
        </div>
      </Link>

      <div className="absolute right-1 top-2 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
        <DropdownMenu>
          <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
            <Button variant="ghost" size="icon" className="h-7 w-7">
              <MoreVertical className="h-3.5 w-3.5" />
              <span className="sr-only">Open menu</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
            <DropdownMenuItem onClick={() => onStatusUpdate(prompt.record.id, isLive ? 'archived' : 'live')}>
              {isLive ? (
                <>
                  <Archive className="mr-2 h-4 w-4" />
                  <span>Archive</span>
                </>
              ) : (
                <>
                  <ArchiveRestore className="mr-2 h-4 w-4" />
                  <span>Unarchive</span>
                </>
              )}
            </DropdownMenuItem>
            <DropdownMenuItem
              className="text-destructive focus:text-destructive"
              onClick={() => onDeleteClick(prompt)}
            >
              <Trash className="mr-2 h-4 w-4" />
              <span>Delete</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}, (prev, next) => {
  // ⚡ Bolt Optimization:
  // Now that 'prompt' object references are stable for unchanged items,
  // and handlers are stable (useCallback), we can rely on reference equality for most checks.
  // We still check deep properties in case we missed a reference update or for robustness,
  // but if the reference matches, it's a huge win.

  if (prev.prompt === next.prompt && prev.isSelected === next.isSelected) {
    return true;
  }

  return (
    prev.isSelected === next.isSelected &&
    prev.prompt.record.id === next.prompt.record.id &&
    prev.prompt.record.title === next.prompt.record.title &&
    prev.prompt.replyCount === next.prompt.replyCount &&
    prev.prompt.record.status === next.prompt.record.status &&
    prev.prompt.record.createdAt?.getTime() === next.prompt.record.createdAt?.getTime()
  );
});
