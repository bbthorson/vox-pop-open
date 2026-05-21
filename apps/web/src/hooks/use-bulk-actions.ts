import { useState, useCallback } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import { toast } from 'sonner';

type BulkAction = 'markRead' | 'archive' | 'delete' | 'restore';

export function useBulkActions() {
  const queryClient = useQueryClient();
  const { authenticatedApi } = useAuth();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }, []);

  const selectAll = useCallback((allIds: string[]) => {
    setSelectedIds(new Set(allIds));
  }, []);

  const deselectAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const enterMultiSelect = useCallback(() => {
    setIsMultiSelectMode(true);
  }, []);

  const exitMultiSelect = useCallback(() => {
    setIsMultiSelectMode(false);
    setSelectedIds(new Set());
  }, []);

  const bulkMutation = useMutation({
    mutationFn: async ({ action }: { action: BulkAction }) => {
      const replyIds = [...selectedIds];
      await authenticatedApi.postData('/replies/bulk-action', { replyIds, action });
      return { count: replyIds.length, action };
    },
    onSuccess: ({ count, action }) => {
      const labels: Record<BulkAction, string> = {
        markRead: 'marked as read',
        archive: 'archived',
        delete: 'deleted',
        restore: 'restored',
      };
      toast.success(`${count} ${count === 1 ? 'reply' : 'replies'} ${labels[action]}`);
      exitMultiSelect();
      queryClient.invalidateQueries({ queryKey: ['replies'] });
    },
    onError: () => {
      toast.error('Bulk action failed');
    },
  });

  const executeBulkAction = useCallback((action: BulkAction) => {
    if (selectedIds.size === 0) return;
    bulkMutation.mutate({ action });
  }, [selectedIds, bulkMutation]);

  return {
    selectedIds,
    isMultiSelectMode,
    toggleSelect,
    selectAll,
    deselectAll,
    enterMultiSelect,
    exitMultiSelect,
    executeBulkAction,
    isBulkActionPending: bulkMutation.isPending,
  };
}
