import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import {
  EditorialNotice,
  EDITORIAL_NOTICE_ACTION_CLASS,
} from '@/components/public/EditorialNotice';

/**
 * Root 404 for the public capture surface — reached when a handle doesn't
 * resolve (`[handle]/page.tsx` → `notFound()`).
 *
 * Editorial register, not the workspace one: this page sits inside the same
 * warm-paper shell as the profile and prompt pages, so the previous Shadcn
 * button + sans-serif `font-bold` heading read as a dashboard screen wedged
 * into a magazine.
 *
 * The action goes to the MARKETING apex — the product's front door. It used to
 * be a relative `/`, which this app had no page for, so the 404's only
 * affordance led to another 404. (`/` now redirects there too, via page.tsx.)
 */
export default function PublicNotFound() {
  return (
    <EditorialNotice
      title="No line here"
      action={
        <a href={APP_CONFIG.MARKETING_URL} className={EDITORIAL_NOTICE_ACTION_CLASS}>
          Go to {APP_CONFIG.NAME}
        </a>
      }
    >
      This handle doesn&apos;t exist, or the creator has changed it. Check the
      spelling — handles look like <span className="text-ink-strong">@name</span>.
    </EditorialNotice>
  );
}
