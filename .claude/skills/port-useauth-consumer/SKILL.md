---
name: port-useauth-consumer
description: Migrate one apps/web component or hook off the legacy `useAuth()` (FirebaseAuthProvider) surface onto the typed `AuthPort` hooks (`useAuthState` / `useAuthAdapter` / `useAuthenticatedApi`). Use when the user asks to "port <component> to the auth port", "migrate <consumer> off useAuth", or otherwise advance Phase C of the auth finalization (specs/drafts/auth-finalization-plan.md). One consumer at a time, mechanically.
---

# Port a `useAuth()` consumer to the AuthPort

Phase C of `specs/drafts/auth-finalization-plan.md`. Phase A landed the typed port + adapters + the root `AuthAdapterScope`; Phase C moves the ~27 legacy `useAuth()` consumers onto the port hooks, one at a time, and finally deletes `FirebaseAuthProvider`. This skill does one consumer.

## Prerequisites

1. The port hooks exist in `apps/web/src/components/auth/auth-adapter-scope.tsx`:
   - `useAuthState(): AuthState` — reactive auth state (read-half).
   - `useAuthAdapter(): AuthPort` — the adapter (action-half: `getToken`/`signIn`/`signOut`/…).
2. For consumers that use `authenticatedApi`: a `useAuthenticatedApi()` hook must exist (a `createAuthenticatedApi` whose `TokenProvider.getToken` calls `useAuthAdapter().getToken()` and unwraps the `Result`). **It doesn't exist yet** — build it in the first batch that touches an `authenticatedApi` consumer (see "The `authenticatedApi` category" below), then reuse it.
3. The consumer is reached by a route under an `AuthAdapterScope` — authenticated layouts inject the Firebase adapter via `AuthenticatedProviders`; anonymous routes get the root stub. (Both satisfy the hooks; the stub reports `signed-out`.)

## Step 1 — Classify what the consumer reads from `useAuth()`

`grep` the consumer for its destructure. Map each field:

| Legacy `useAuth()` field | Port replacement |
|---|---|
| `user` (truthiness / `user.uid` / `user.phoneNumber`) | `useAuthState()` → `state.status === 'signed-in' ? state.user : null` (the canonical user is `{ uid, phoneNumber }`). |
| `loading` | `useAuthState()` → `state.status === 'hydrating'`. **But read the SSR nuance in Step 3 first** — you usually branch on `signed-in` vs. not, not on `hydrating`. |
| `authenticatedApi` | `useAuthenticatedApi()` (the token-provider-backed HTTP client). |
| `getToken` (rare; direct) | `useAuthAdapter().getToken()` → returns `Result<string, AuthError>`; drop any `forceRefresh: true` on user-triggered calls. |
| `logout` | `useAuthAdapter().signOut()` (returns `Result`; ignore or surface the error). |
| `authService` / `auth` (raw Firebase) | Prefer a port method. If the consumer genuinely needs a raw Firebase handle (rare — link-phone, custom-token), leave it on `useAuth()` for now and flag it: the port deliberately doesn't expose raw SDK handles. Don't force it. |

If a consumer reads ONLY `user`/`loading`, it's a **read-state** migration (cleanest — see the worked example). If it reads `authenticatedApi`, it's the **HTTP** category (most common, 18/27). If it calls `getToken`/`signIn`/`signOut` directly, it's the **action** category.

## Step 2 — Apply the swap

- **Read-state:** replace `const { user, loading } = useAuth()` with `const authState = useAuthState()` and branch on `authState.status`.
- **HTTP:** replace `const { authenticatedApi } = useAuth()` with `const authenticatedApi = useAuthenticatedApi()`. The call sites (`authenticatedApi.get/post/...`) are unchanged.
- **Action:** replace `const { getToken } = useAuth()` with `const auth = useAuthAdapter()`, then `getToken()` → `auth.getToken()`. Switch on the `Result`:
  ```ts
  const result = await auth.getToken();
  if (!result.ok) {
      setError(describeAuthError(result.error).message); // from lib/auth/auth-error-messages.ts
      return;
  }
  use(result.value);
  ```
  Never invent error copy — always go through `describeAuthError`.

## Step 3 — The `useAuthState()` SSR snapshot nuance (read before branching on `loading`)

`useAuthState()` is `useSyncExternalStore`-backed with a **`signed-out` server/initial-hydration snapshot** (so anonymous routes render correctly with no hydration mismatch). Consequence: on an *authenticated* route the first paint sees `signed-out`, then the adapter settles.

- **Default: branch on `signed-in` vs. not** — don't add a `status === 'hydrating' ? null` branch. With the signed-out snapshot, a hydrating branch just adds an extra `signin → null → real` transition. Treating "not yet signed-in" as the signed-out UI gives a single clean transition. (This is what the pilot does.)
- **Only if a component must show *nothing* until auth settles** (e.g. avoiding any flash of signed-out UI on an authed route): add a `mounted` guard (`useState(false)` + `useEffect(() => setMounted(true))`, render a neutral placeholder until mounted). Use sparingly — it costs a render and reintroduces a loading state.

## Step 4 — Tests

- If the consumer has a test that mocks `@/components/auth/FirebaseAuthProvider`, switch the mock to render under `<AuthAdapterScope adapter={fakeAdapter(state)}>` (see `auth-adapter-scope.test.tsx` / `PublicPromptHeaderActions.test.tsx` for the `fakeAdapter` helper) — exercise the real hook, don't mock `useAuthState`/`useAuthAdapter`.
- If the consumer had **no** test and is reachable by a real flow, add a focused one (the recipe's regression guard). Cover the auth states the component branches on.

## Step 5 — Verify

```bash
npx vitest run --root apps/web                  # full suite — no regressions
npm run typecheck -w @vox-pop/web               # clean (ignore the pre-existing @atproto/api worktree gap)
npm run lint -w @vox-pop/web                     # 0 errors on touched files
```

## The `authenticatedApi` category (the bulk — 18/27)

`AuthPort` has no HTTP client, so these consumers can't just read `getToken`. Build `useAuthenticatedApi()` once (first batch):

```ts
// apps/web/src/components/auth/use-authenticated-api.ts (sketch)
export function useAuthenticatedApi(): AuthenticatedApi {
    const auth = useAuthAdapter();
    return useMemo(() => createAuthenticatedApi({
        getToken: async (forceRefresh) => {
            const r = await auth.getToken({ forceRefresh });
            return r.ok ? r.value : null; // legacy TokenProvider contract is string | null
        },
    }), [auth]);
}
```

Then each `authenticatedApi` consumer is a one-line swap (`useAuth()` → `useAuthenticatedApi()`). The 401-retry path inside `createAuthenticatedApi` already passes `forceRefresh: true` — keep it.

## Suggested batch order (Phase C)

1. **Read-state pilot** — `PublicPageHeaderAction` (done; the worked example).
2. **Build `useAuthenticatedApi()`** + migrate the dashboard hooks (`use-dashboard-data`, `use-reply-*`, `use-prompt-creation`, etc. — all `authenticatedApi`).
3. **user/settings** — `LoginWidget`, `SettingsForm`, `CallForwardingSetup` (mixed `authenticatedApi` + `authService`/`auth`; the raw-handle ones may need a port method or a documented exception).
4. **public** — `PublicPrompt`, `AuthGate` (already partly on the port from Step 7), notifications/hooks.
5. **Final batch — retire `FirebaseAuthProvider`**: once no consumer reads legacy `useAuth()`, delete the provider + the `stubContextValue`/`throwingHandle` proxies. This is the change that *fully* closes the cross-route-group remount race (Step 6 only mitigated it via the singleton adapter).

## Worked example (the pilot)

`PublicPageHeaderAction` in `apps/web/src/components/public/PublicPromptHeaderActions.tsx`:

```diff
-import { useAuth } from '@/components/auth/FirebaseAuthProvider';
+import { useAuthState } from '@/components/auth/auth-adapter-scope';
 ...
-  const { user, loading } = useAuth();
-  if (loading) return null;
-  if (user) {
+  const authState = useAuthState();
+  if (authState.status === 'signed-in') {
     return (/* dashboard icon */);
   }
   return (/* sign-in link */);
```

Test: `PublicPromptHeaderActions.test.tsx` renders it under `<AuthAdapterScope adapter={fakeAdapter(state)}>` for `signed-in` / `signed-out` / `hydrating` and asserts the link. No mock of the hook.

## Gotchas

- **Don't migrate `authService`/`auth` raw-handle consumers by force.** The port intentionally doesn't expose Firebase instances. If a consumer needs `signInWithCustomToken` or `linkWithCredential`, either add a port method (design pass) or leave it on legacy `useAuth()` and flag it for the final batch.
- **Don't drop the `forceRefresh: true` on the 401-retry path** inside `createAuthenticatedApi` — that's the one legitimate force-refresh (Step 4 of the plan).
- **One consumer per PR (or a tight themed batch).** Each is a behavior point; keep the diff reviewable and the suite green between them.
- **Update the plan doc's Phase C progress** as consumers land, so the next session knows what's left.
