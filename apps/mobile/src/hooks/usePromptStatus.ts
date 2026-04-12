import { useMutation, useQueryClient } from '@tanstack/react-query';
import { promptService } from '../services/prompts';
import { toast } from './useToast';
import type { PromptView } from '@vox-pop/shared';

type PromptStatus = 'live' | 'archived';

const QUERY_KEY = ['prompts'];

export function usePromptStatus() {
  const queryClient = useQueryClient();

  const statusMutation = useMutation({
    mutationFn: ({ promptId, status }: { promptId: string; status: PromptStatus }) =>
      promptService.updateStatus(promptId, status),

    onMutate: async ({ promptId, status }) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const previous = queryClient.getQueryData<PromptView[]>(QUERY_KEY);

      queryClient.setQueryData<PromptView[]>(QUERY_KEY, (old) => {
        if (!old) return old;
        return old.map((p): PromptView =>
          p.record.id === promptId
            ? { ...p, record: { ...p.record, status } }
            : p,
        );
      });

      return { previous };
    },

    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(QUERY_KEY, context.previous);
      }
      toast('Failed to update prompt');
    },

    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (promptId: string) => promptService.deletePrompt(promptId),

    onMutate: async (promptId) => {
      await queryClient.cancelQueries({ queryKey: QUERY_KEY });
      const previous = queryClient.getQueryData<PromptView[]>(QUERY_KEY);

      queryClient.setQueryData<PromptView[]>(QUERY_KEY, (old) => {
        if (!old) return old;
        return old.filter((p) => p.record.id !== promptId);
      });

      return { previous };
    },

    onError: (_err, _vars, context) => {
      if (context?.previous) {
        queryClient.setQueryData(QUERY_KEY, context.previous);
      }
      toast('Failed to delete prompt');
    },

    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
    },
  });

  return { statusMutation, deleteMutation };
}
