import { cookies } from 'next/headers';
import { getAdminAuth, isUsingEmulator } from '@/lib/firebase/admin';
import { serverProxy } from '@/lib/api/server-proxy';
import { SESSION_COOKIE_NAME } from '@/lib/constants';
import type { ReplyView } from 'shared/types';
import { toReplyViewPublic } from 'shared/types';
import { HydrationBoundary, dehydrate, QueryClient } from '@tanstack/react-query';
import { UnifiedDashboardClient } from '@/components/features/dashboard/UnifiedDashboardClient';
import { organizationService } from '@/services/organizations';

interface PageProps {
  searchParams?: Promise<{ [key: string]: string | string[] | undefined }>;
}

export default async function DashboardPage(props: PageProps) {
  const searchParams = await props.searchParams;
  const promptId = typeof searchParams?.promptId === 'string' ? searchParams.promptId : undefined;
  const replyId = typeof searchParams?.replyId === 'string' ? searchParams.replyId : undefined;
  const personId = typeof searchParams?.person === 'string' ? searchParams.person : undefined;

  const sessionCookie = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  const decodedToken = await getAdminAuth().verifySessionCookie(sessionCookie!, !isUsingEmulator());
  const currentUserId = decodedToken.uid;
  const currentOrg = (decodedToken.currentOrg as string) || null;

  // Fetch prompts, people, and user's orgs in parallel
  const [prompts, enrichedRepliers, userOrgs] = await Promise.all([
    currentOrg
      ? serverProxy.prompts.getPromptsForOrgContext(currentOrg)
      : serverProxy.prompts.getPromptsForUser(currentUserId),
    serverProxy.feeds.getPeopleList(currentUserId, currentOrg),
    organizationService.getUserOrganizations(currentUserId),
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
      const promptForService = {
        id: prompt.record.id,
        authorId: prompt.author.id,
        status: prompt.record.status,
      };
      replies = await serverProxy.replies.getRepliesForPrompt(currentUserId, promptForService, prompt.author);
    }
  }

  const queryClient = new QueryClient();

  // Hydrate people list into cache
  queryClient.setQueryData(['people-list'], { enrichedRepliers });

  // Hydrate prompt data if deep-linked
  if (promptId && prompt) {
    queryClient.setQueryData(['prompt', promptId], prompt);
    queryClient.setQueryData(['replies', promptId, false], replies.map(toReplyViewPublic));
  }

  return (
    <HydrationBoundary state={dehydrate(queryClient)}>
      <UnifiedDashboardClient
        userId={currentUserId}
        initialPrompts={prompts}
        activePromptId={promptId}
        initialReplyId={replyId}
        initialPersonId={personId}
        currentOrgId={currentOrg}
        orgOptions={orgOptions}
      />
    </HydrationBoundary>
  );
}
