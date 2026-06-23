import { redirect } from 'next/navigation';

/**
 * Legacy alias: `/dashboard/performance` → the renamed Prompts tab
 * (`?tab=prompts`). The Performance tab was renamed to Prompts (it lists the
 * user's prompts); kept so old links/bookmarks still resolve.
 */
export default function PerformanceRedirect() {
  redirect('/dashboard?tab=prompts');
}
