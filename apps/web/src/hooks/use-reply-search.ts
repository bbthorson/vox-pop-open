import { useState, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/components/auth/FirebaseAuthProvider';
import type { ReplyView } from 'shared/types';
import { TIMING } from '@/config/timing';
import { useDebounce } from './use-debounce';

interface SearchFilters {
  promptId?: string;
  status?: 'live' | 'archived' | 'all';
  dateFrom?: string;
  dateTo?: string;
  readStatus?: 'read' | 'unread' | 'all';
}

interface SearchResponse {
  replies: ReplyView[];
  query: string;
}

export function useReplySearch() {
  const { authenticatedApi } = useAuth();
  const [searchQuery, setSearchQuery] = useState('');
  const [filters, setFilters] = useState<SearchFilters>({});
  const [isSearchActive, setIsSearchActive] = useState(false);

  const debouncedQuery = useDebounce(searchQuery, TIMING.SEARCH_DEBOUNCE);

  const queryParams = useMemo(() => {
    const params = new URLSearchParams();
    if (debouncedQuery) params.set('q', debouncedQuery);
    if (filters.promptId) params.set('promptId', filters.promptId);
    if (filters.status) params.set('status', filters.status);
    if (filters.dateFrom) params.set('dateFrom', filters.dateFrom);
    if (filters.dateTo) params.set('dateTo', filters.dateTo);
    if (filters.readStatus) params.set('readStatus', filters.readStatus);
    return params.toString();
  }, [debouncedQuery, filters]);

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ['reply-search', debouncedQuery, filters],
    queryFn: () => authenticatedApi.get<SearchResponse>(`/replies/search?${queryParams}`),
    enabled: isSearchActive && debouncedQuery.length >= 2,
    staleTime: TIMING.STALE_TIME.SEARCH,
  });

  return {
    searchQuery,
    setSearchQuery,
    filters,
    setFilters,
    isSearchActive,
    setIsSearchActive,
    searchResults: data?.replies ?? [],
    isSearching: isLoading || isFetching,
    hasResults: !!data,
  };
}
