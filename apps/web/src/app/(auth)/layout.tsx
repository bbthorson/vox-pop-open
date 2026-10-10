/**
 * Layout for the auth surface (login, dev-login).
 *
 * Plan D pre-staging (P3): the auth pages were split out of `(public)` into
 * their own route group so the public viewer stays a pure, auth-free,
 * open-sourceable SSR unit. The parens are stripped from the URL, so
 * `(auth)/login` still serves `/login` — this move is URL-preserving.
 *
 * This is a no-op pass-through (like the old `(public)/layout.tsx`). The
 * shell (Header/Footer) comes from the parent AppLayout; the sign-in widget's
 * auth provider (`AuthenticatedProviders`) is pulled in by the per-route
 * sub-layouts (login/, dev-login/) that actually need the auth adapter. The eventual `auth.voxpop…`
 * origin (Plan D step 2, gated) lifts this whole group out. See
 * specs/plan-d-repo-split.md § Pre-staging.
 */
export default function AuthLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <>{children}</>;
}
