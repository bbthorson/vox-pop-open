import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuthenticatedApi } from '@vox-pop/web-auth/components/auth/use-authenticated-api';
import type { ReplyView } from 'shared/types/views';
import { toast } from 'sonner';

type ReplyStatus = 'live' | 'archived' | 'deleted';

interface UseReplyStatusOptions {
  activePromptId?: string | null;
}

export function useReplyStatusMutation({ activePromptId }: UseReplyStatusOptions = {}) {
  const queryClient = useQueryClient();
  const authenticatedApi = useAuthenticatedApi();

  return useMutation({
    mutationFn: async ({ replyId, status }: { replyId: string; status: ReplyStatus }) => {
      await authenticatedApi.patchData(`/replies/${replyId}/status`, { status });
      return { replyId, status };
    },
    onMutate: async ({ replyId, status }) => {
      // Cancel in-flight fetches
      await queryClient.cancelQueries({ queryKey: ['replies', activePromptId] });

      // Snapshot previous data for rollback
      const previousReplies = queryClient.getQueryData<ReplyView[]>(['replies', activePromptId]);

      // Optimistic update: update reply status in cache
      if (previousReplies) {
        queryClient.setQueryData<ReplyView[]>(
          ['replies', activePromptId],
          previousReplies.map(r =>
            r.record.id === replyId
              ? { ...r, record: { ...r.record, status } }
              : r
          )
        );
      }

      return { previousReplies };
    },
    onError: (_err, _vars, context) => {
      // Rollback on error
      if (context?.previousReplies) {
        queryClient.setQueryData(['replies', activePromptId], context.previousReplies);
      }
      toast.error('Failed to update reply status');
    },
    onSuccess: (_data, { status }) => {
      const label = status === 'archived' ? 'archived' : status === 'deleted' ? 'deleted' : 'restored';
      toast.success(`Reply ${label}`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['replies'] });
    },
  });
}
