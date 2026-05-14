import { useState, useCallback } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { replyService } from '../services/replies';
import { toast } from './useToast';

type BulkAction = 'markRead' | 'archive' | 'delete' | 'restore';

// Replies are now keyed by promptId (`['replies', promptId]`); invalidating
// the `['replies']` prefix clears every cached prompt's replies after a
// bulk action, which is the safe default.
const QUERY_KEY = ['replies'];

export function useBulkActions() {
  const queryClient = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [multiSelectMode, setMultiSelectMode] = useState(false);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      // Exit multi-select if nothing selected
      if (next.size === 0) setMultiSelectMode(false);
      return next;
    });
  }, []);

  const selectAll = useCallback((ids: string[]) => {
    setSelectedIds(new Set(ids));
  }, []);

  const deselectAll = useCallback(() => {
    setSelectedIds(new Set());
    setMultiSelectMode(false);
  }, []);

  const enterMultiSelect = useCallback((id: string) => {
    setMultiSelectMode(true);
    setSelectedIds(new Set([id]));
  }, []);

  const bulkMutation = useMutation({
    mutationFn: ({ action }: { action: BulkAction }) =>
      replyService.bulkAction(Array.from(selectedIds), action),

    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: QUERY_KEY });
      deselectAll();
    },

    onError: () => {
      toast('Bulk action failed');
    },
  });

  const executeBulkAction = useCallback(
    (action: BulkAction) => {
      if (selectedIds.size === 0) return;
      bulkMutation.mutate({ action });
    },
    [selectedIds, bulkMutation],
  );

  return {
    selectedIds,
    multiSelectMode,
    toggleSelect,
    selectAll,
    deselectAll,
    enterMultiSelect,
    executeBulkAction,
    isLoading: bulkMutation.isPending,
    selectedCount: selectedIds.size,
  };
}
