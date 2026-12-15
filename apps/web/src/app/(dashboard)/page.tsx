import { requireSession } from '@/lib/auth/require-session';
import { serverProxy } from '@vox-pop/bff-client/server-proxy';
import type { ReplyView } from 'shared/types/views';
import { toReplyViewPublic } from 'shared/types/views';
import { HydrationBoundary, dehydrate, QueryClient } from '@tanstack/react-query';
import { UnifiedDashboardClient } from '@/components/features/dashboard/UnifiedDashboardClient';
import { replyFeedFilterKey } from '@/hooks/reply-feed-key';
import { peopleSortFromParam } from 'shared/types/people';
import { parsePersonDrillIn } from '@/lib/person-drill-in';
import { promptSortFromParam, promptStatusFromParam } from 'shared/types/prompts';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function DashboardPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const promptId = typeof searchParams?.promptId === 'string' ? searchParams.promptId : undefined;
  const replyId = typeof searchParams?.replyId === 'string' ? searchParams.replyId : undefined;
  const personId = typeof searchParams?.person === 'string' ? searchParams.person : undefined;
  const tab = typeof searchParams?.tab === 'string' ? searchParams.tab : undefined;
  // `?share=1` — a one-shot signal set by the create-prompt flow, asking the
  // Prompts tab to lead the deep-linked prompt's detail pane with the "Share
  // this prompt" callout. Only meaningful alongside `promptId`; the tab strips
  // it from the URL once consumed so a refresh doesn't re-suggest sharing.
  const justPublished = searchParams?.share === '1' && !!promptId;
  // Inbox tab is the default landing (no `?tab=` param) and the explicit
  // `?tab=inbox` selection. Server-hydrate the feed first page for both so
  // the inbox renders instant without a client roundtrip. `replies` is the
  // pre-rename alias — accepted here so an old bookmark still gets its feed
  // server-hydrated rather than silently falling back to a client fetch.
  const shouldHydrateRepliesFeed =
    tab === undefined || tab === 'inbox' || tab === 'replies';

  // Pull non-default filter params off the URL so the server hydrates with
  // the same filter the client hook builds on first render. Without this, a
  // shared link like `?tab=inbox&status=archived` would seed the default
  // cache key but the client would ask for the archived one, missing the
  // hydration and firing an immediate refetch.
  const rawStatus = typeof searchParams?.status === 'string' ? searchParams.status : undefined;
  const feedStatus: 'live' | 'archived' | 'all' =
    rawStatus === 'archived' || rawStatus === 'all' ? rawStatus : 'live';
  // Search query (`?q=`). Mirrored so a search view is shareable and survives
  // a refresh (R7). Results themselves are always client-fetched — the search
  // endpoint is a bounded scan, not something worth blocking SSR on.
  const searchQuery = typeof searchParams?.q === 'string' ? searchParams.q : undefined;
  const rawReadStatus =
    typeof searchParams?.readStatus === 'string' ? searchParams.readStatus : undefined;
  const feedReadStatus: 'all' | 'read' | 'unread' =
    rawReadStatus === 'read' || rawReadStatus === 'unread' ? rawReadStatus : 'all';

  // The other two tabs' list arrangements. Unlike the Inbox filters above,
  // none of these touches a query key — Prompts and Relationships sort, search
  // and filter client-side over lists this page has already hydrated — so they
  // are read purely to seed first render rather than to keep a cache lookup
  // honest. Parsed with the shared helpers, which fall back to the default for
  // anything unrecognized: these come off a link and are not to be trusted.
  const str = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);
  const promptSort = promptSortFromParam(str(searchParams?.promptSort));
  const promptStatus = promptStatusFromParam(str(searchParams?.promptStatus));
  const promptQuery = str(searchParams?.promptQ);
  const peopleSort = peopleSortFromParam(str(searchParams?.peopleSort));
  const peopleQuery = str(searchParams?.peopleQ);
  // The Relationships drill-in (`?view=prompts&theirPromptId=`). Read here so
  // the first render is already at the level the URL names.
  const peopleDrillIn = parsePersonDrillIn({
    get: (name: string) => str(searchParams?.[name]) ?? null,
  });

  // The (dashboard)/layout.tsx auth gate ran before this page and already
  // verified the cookie — `requireSession` re-checks so a missing/invalid
  // cookie on this code path (layout regression, deploy skew) produces a
  // clean /login redirect instead of jose's opaque `ERR_JWS_INVALID` RSC
  // render error.
  const session = await requireSession();
  const currentUserId = session.uid;

  // The org context comes from `?org=`, honoured only for an org the viewer
  // belongs to (`components/features/dashboard/active-org.tsx`). Not the
  // session's `currentOrg` claim: switching never re-mints the session, so the
  // claim does not follow a switch. The memberships are read first because
  // the prompt and people reads below depend on which context won.
  const userOrgs = await serverProxy.organizations.getUserOrganizations(currentUserId);
  const requestedOrg = str(searchParams?.org);
  const currentOrg = requestedOrg && userOrgs.some((o) => o.record.id === requestedOrg) ? requestedOrg : null;

  // Fetch prompts, people AND (conditionally) the first page of the replies
  // feed — all in parallel.
  const [prompts, enrichedRepliers, repliesFeedFirstPage] = await Promise.all([
    currentOrg
      ? serverProxy.prompts.getPromptsForOrgContext(currentOrg)
      : serverProxy.prompts.getPromptsForUser(currentUserId),
    serverProxy.feeds.getPeopleList(currentUserId, currentOrg),
    shouldHydrateRepliesFeed
      ? serverProxy.replies
          .getFeed(
            {
              status: feedStatus,
              readStatus: feedReadStatus,
              promptId: promptId ?? undefined,
            },
            { limit: 20 },
          )
          // SSR feed hydration is an optimization, not load-bearing — its
          // only purpose is to seed React Query's cache so the Replies tab's
          // first paint doesn't fire a client fetch. The client's
          // `useReplyFeed` hook fetches the same endpoint on mount, so a
          // failed pre-fetch should degrade gracefully (skip the seed) rather
          // than crash the entire dashboard. Logs enough detail to diagnose
          // the upstream cause next time it fires.
          .catch((err: unknown) => {
            const message = err instanceof Error ? err.message : String(err);
            console.error(
              '[dashboard] SSR replies-feed hydration failed (path=/api/v1/replies/feed); ' +
                'falling back to client-side fetch:',
              message,
            );
            return null;
          })
      : Promise.resolve(null),
  ]);

  // Build org options for the context switcher
  const orgOptions = userOrgs.map(o => ({
    id: o.record.id,
    name: o.record.name,
    slug: o.record.slug,
    role: o.currentUserRole || 'member',
  }));

  // If a specific prompt is deep-linked, fetch its replies too
  let prompt = null;
  let replies: ReplyView[] = [];

  if (promptId) {
    prompt = await serverProxy.prompts.getPromptData(promptId);
    if (prompt) {
      // Simplified signature (post-Phase-3.1-A3): the method now takes
      // just `(promptId, viewerUid)` — orchestration (prompt lookup,
      // recipient derivation, owner-aware projection) moved into the
      // transport layer so HTTP and in-process behave identically.
      replies = await serverProxy.replies.getRepliesForPrompt(promptId, currentUserId);
    }
  }

  const queryClient = new QueryClient();

  // Hydrate people list into cache. Cache key MUST include the org
  // context (matching PeoplePageClient's query key shape) so that the
  // hydration hits the same entry the client-side refetch will use,
  // and so an org-context switch doesn't read a stale personal-context
  // list. `enrichedRepliers` here was fetched via
  // `serverProxy.feeds.getPeopleList(currentUserId, currentOrg)` above.
  queryClient.setQueryData(['people-list', currentOrg ?? null], { enrichedRepliers });

  // Hydrate the prompts list — matches `useDashboardData`'s `useInfiniteQuery`
  // shape (`{ pages: [{ items, nextCursor }], pageParams: [undefined] }`)
  // and the same `['prompts', '']` queryKey the hook reads. PromptsTab
  // used to do this seeding in a post-mount `useEffect`; centralizing it
  // here means all three tabs share one hydration pattern: page.tsx seeds,
  // `<HydrationBoundary>` ships the dehydrated state, client hooks read with
  // `refetchOnMount: false`.
  // In an org context the key carries the org, matching `useDashboardData`.
  queryClient.setQueryData(currentOrg ? ['prompts', '', currentOrg] : ['prompts', ''], {
    pages: [{ items: prompts, nextCursor: null }],
    pageParams: [undefined],
  });

  // Hydrate prompt data if deep-linked
  if (promptId && prompt) {
    queryClient.setQueryData(['prompt', promptId], prompt);
    queryClient.setQueryData(['replies', promptId, false], replies.map(toReplyViewPublic));
  }

  // Hydrate the replies-feed first page when landing on the Replies tab.
  // The cache key + page shape exactly match `useReplyFeed`'s
  // `useInfiniteQuery` contract — `replyFeedFilterKey` builds a stable
  // projection so the client's identical default-filter call hits the cache
  // instead of firing a network request on first render.
  if (repliesFeedFirstPage) {
    const key = replyFeedFilterKey({
      promptId: promptId ?? null,
      status: feedStatus,
      readStatus: feedReadStatus,
    });
    queryClient.setQueryData(['replies-feed', key], {
      pages: [repliesFeedFirstPage],
      pageParams: [undefined],
    });
  }

  // Deep-link recovery: when the URL carries `?replyId=` and the reply
  // isn't on the first seeded feed page, hydrate `['reply', replyId]` so
  // the detail pane paints instantly without the client having to fall
  // through to a fetch. Skips the round-trip entirely for the common case
  // where the reply *is* on the first page. Matches the fallback query in
  // `RepliesTab.tsx` (same key, same shape).
  if (replyId && shouldHydrateRepliesFeed) {
    const inFirstPage = repliesFeedFirstPage?.items.some(
      (r) => r.record.id === replyId,
    );
    if (!inFirstPage) {
      try {
        const fallback = await serverProxy.replies.getById(replyId);
        // null = 404 (gone) or 403 (forbidden) on the server. Seeding null
        // means the client's `useQuery` skips its fetch and renders the
        // empty detail-pane state immediately.
        queryClient.setQueryData(['reply', replyId], fallback);
      } catch {
        // Don't let a single-reply lookup failure block dashboard render —
        // the client will retry on mount.
      }
    }
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <UnifiedDashboardClient
        userId={currentUserId}
        initialPrompts={prompts}
        activePromptId={promptId}
        justPublished={justPublished}
        initialReplyId={replyId}
        initialPersonId={personId}
        initialFeedStatus={feedStatus}
        initialFeedReadStatus={feedReadStatus}
        initialSearchQuery={searchQuery}
        initialPromptSort={promptSort}
        initialPromptStatus={promptStatus}
        initialPromptQuery={promptQuery}
        initialPeopleSort={peopleSort}
        initialPeopleQuery={peopleQuery}
        initialPeopleDrillIn={peopleDrillIn}
        currentOrgId={currentOrg}
        orgOptions={orgOptions}
      />
    </HydrationBoundary>
  );
}
