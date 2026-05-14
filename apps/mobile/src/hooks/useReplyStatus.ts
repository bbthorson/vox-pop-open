import { useMutation, useQueryClient } from '@tanstack/react-query';
import { replyService } from '../services/replies';
import { toast } from './useToast';
import type { ReplyView } from '@vox-pop/shared';

type ReplyStatus = 'live' | 'archived' | 'deleted';

// Replies are keyed by promptId (`['replies', promptId]`). Optimistic
// updates iterate every reply cache via setQueriesData so we don't need
// to know which prompt's cache holds the target reply.
const QUERY_KEY = ['replies'];

/**
 * Mutation hook for changing a reply's status with optimistic cache updates.
 * Ported from web's use-reply-status.ts pattern.
 */
export function useReplyStatus() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ replyId, status }: { replyId: string; status: ReplyStatus }) =>
      replyService.updateStatus(replyId, status),

    onMutate: async ({ replyId, status }) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });

      // Snapshot every reply cache for rollback. `getQueriesData` returns
      // `[queryKey, data][]` for every cache matching the prefix.
      const previous = queryClient.getQueriesData<ReplyView[]>({ queryKey: QUERY_KEY });

      queryClient.setQueriesData<ReplyView[]>({ queryKey: QUERY_KEY }, (old) => {
        if (!old) return old;
        return old.map((r): ReplyView =>
          r.record.id === replyId
            ? { ...r, record: { ...r.record, status } }
            : r,
        );
      });

      return { previous };
    },

    onError: (_err, _vars, context) => {
      if (context?.previous) {
        for (const [key, data] of context.previous) {
          queryClient.setQueryData(key, data);
        }
      }
      toast('Failed to update reply');
    },

    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
}
