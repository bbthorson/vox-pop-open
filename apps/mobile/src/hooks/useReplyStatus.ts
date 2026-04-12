import { useMutation, useQueryClient } from '@tanstack/react-query';
import { replyService } from '../services/replies';
import { toast } from './useToast';
import type { ReplyView } from '@vox-pop/shared';

type ReplyStatus = 'live' | 'archived' | 'deleted';

const QUERY_KEY = ['inbox'];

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

      const previous = queryClient.getQueryData<ReplyView[]>(QUERY_KEY);

      queryClient.setQueryData<ReplyView[]>(QUERY_KEY, (old) => {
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
        queryClient.setQueryData(QUERY_KEY, context.previous);
      }
      toast('Failed to update reply');
    },

    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });
}
