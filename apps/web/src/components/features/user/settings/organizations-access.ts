import type { ProfileView } from 'shared/types/views';

/**
 * Whether the Organizations settings page is active for this viewer.
 *
 * Everyone sees the page (Brad, 2026-10-04), but it only becomes active on
 * Creator Pro — the tier `docs/features/organizations-create.md` names for
 * creating an org — or for someone already added to an org, who has
 * memberships to see whatever their own plan is.
 *
 * Copy, not a gate: when org creation ships, the enforcement is
 * `requireCreatorPro()` on `POST /api/v1/organizations`
 * (`docs/feature-gates.md` step 1). This only decides what the page renders.
 */
export function organizationsUnlocked(tier: ProfileView['tier'], organizationCount: number): boolean {
  return tier === 'creator_pro' || organizationCount > 0;
}
