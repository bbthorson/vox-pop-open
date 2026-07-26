'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import {
  EditorialNotice,
  EDITORIAL_NOTICE_ACTION_CLASS,
} from '@/components/public/EditorialNotice';

/**
 * 404 for the reply-capture route. Without this file, all four `notFound()`
 * calls in `page.tsx` fell through to the ROOT not-found, which says "this
 * handle doesn't exist" — wrong on every count here: the handle usually
 * resolved fine, and it's the prompt that's missing, closed, or owned by
 * someone else.
 *
 * Reachable states, all of which this copy has to cover honestly:
 *  - the prompt id doesn't exist (deleted, or a bad share link)
 *  - the prompt exists but belongs to a different creator than the handle
 *  - the org-attribution gap (an Antiphony post carries no `orgId`, so the org
 *    branch 404s — see apphosting.prompts.yaml)
 *
 * A 404 boundary receives no route params, so the handle is recovered from the
 * pathname — same trick (and same `URIError` guard) as `PublicShell`. A
 * relative `href=".."` is NOT an option: URL resolution from `/@handle/id`
 * takes `..` to `/`, not to the profile.
 */
export default function PublicPromptNotFound() {
  const pathname = usePathname();

  const handle = (() => {
    const first = pathname.split('/').filter(Boolean)[0];
    if (!first) return null;
    try {
      return decodeURIComponent(first).replace(/^@/, '');
    } catch {
      // Malformed percent-encoding (`/%`, `/%g`) — degrade to the raw segment
      // rather than throwing out of an error page.
      return first.replace(/^@/, '');
    }
  })();

  return (
    <EditorialNotice
      title="This line has closed"
      action={
        // Back to the creator rather than off to marketing: the visitor came
        // here for this creator, and their other open lines are one hop away.
        handle ? (
          <Link href={`/@${handle}`} className={EDITORIAL_NOTICE_ACTION_CLASS}>
            See @{handle}&apos;s open lines
          </Link>
        ) : (
          <a href={APP_CONFIG.MARKETING_URL} className={EDITORIAL_NOTICE_ACTION_CLASS}>
            Go to {APP_CONFIG.NAME}
          </a>
        )
      }
    >
      The prompt you&apos;re looking for isn&apos;t open for replies — it may
      have been removed, or the link may be incomplete.
    </EditorialNotice>
  );
}
