import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import { toast } from 'sonner';
import {
  applyReplyStatusToCaches,
  invalidateReplyCaches,
  restoreReplyCaches,
  snapshotReplyCaches,
  type ReplyCacheSnapshot,
} from './reply-cache';

type ReplyStatus = 'live' | 'archived';

interface UseReplyStatusOptions {
  /**
   * Retained for call-site compatibility. Cache updates no longer key off it —
   * `reply-cache` walks every reply cache that exists and reads each one's own
   * filter off its query key, which is what makes this work from the inbox
   * (where there is no active prompt) as well as the Prompts tab.
   */
  activePromptId?: string | null;
}

/**
 * Archive / restore a reply.
 *
 * Not delete: the BFF's `PATCH /replies/:id/status` accepts `live | archived`
 * only, so the old `'deleted'` value 400'd at the schema every time. See
 * `ReplyListItemMenu` for the full story.
 *
 * The optimistic path is deliberate rather than invalidate-and-wait: archiving
 * is the inbox's primary action, and leaving the row on screen for a round-trip
 * reads as the action having failed — which is the exact bug this replaced.
 * `reply-cache` owns the surgery; this hook owns the request, the rollback, and
 * the toast.
 */
export function useReplyStatusMutation({ activePromptId }: UseReplyStatusOptions = {}) {
  const queryClient = useQueryClient();
  const authenticatedApi = useAuthenticatedApi();
  void activePromptId;

  return useMutation({
    mutationFn: async ({ replyId, status }: { replyId: string; status: ReplyStatus }) => {
      await authenticatedApi.patchData(`/replies/${encodeURIComponent(replyId)}/status`, { status });
      return { replyId, status };
    },
    onMutate: async ({ replyId, status }): Promise<{ snapshot: ReplyCacheSnapshot }> => {
      // Cancel in-flight reads first, or a response that left the server before
      // our write can land on top of the optimistic state and resurrect the row.
      await Promise.all([
        queryClient.cancelQueries({ queryKey: ['replies-feed'] }),
        queryClient.cancelQueries({ queryKey: ['reply-search'] }),
        queryClient.cancelQueries({ queryKey: ['replies'] }),
        queryClient.cancelQueries({ queryKey: ['reply'] }),
      ]);

      const snapshot = snapshotReplyCaches(queryClient);
      applyReplyStatusToCaches(queryClient, replyId, status);
      return { snapshot };
    },
    onError: (_err, _vars, context) => {
      if (context?.snapshot) restoreReplyCaches(queryClient, context.snapshot);
      toast.error('Failed to update reply status');
    },
    onSuccess: (_data, { status }) => {
      toast.success(`Reply ${status === 'archived' ? 'archived' : 'restored'}`);
    },
    onSettled: () => {
      // Reconcile against the server. This is also what fills in the case
      // `applyReplyStatusToCaches` deliberately won't guess at — a reply that
      // becomes *eligible* for a list it isn't currently in.
      invalidateReplyCaches(queryClient);
    },
  });
}
