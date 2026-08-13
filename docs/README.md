# Vox Pop Documentation

The index for everything in `docs/`, plus a record of the repo's **intentional
structural decisions** — patterns that look like inconsistencies but were put
there deliberately for a security or scalability reason. **Read the "Intentional
architecture decisions" section before "fixing" anything that looks odd.**

For deeper architecture (per-domain specs) see [`../specs/`](../specs/); for the
agent/contributor working guide see [`../CLAUDE.md`](../CLAUDE.md).

---

## Index

| Doc | What it covers |
| :-- | :-- |
| [`API.md`](API.md) | High-level API architecture index pointing to core OpenAPI contracts and app-specific helper APIs. |
| [`tech-debt.md`](tech-debt.md) | **The single "what's left" registry** — drift, deferred migrations, open design questions. **Open items only** — move entries to the archive below when they resolve. |
| [`archive/tech-debt-resolved-2026H1.md`](archive/tech-debt-resolved-2026H1.md) | Resolved tech-debt entries with their diagnosis narratives, indexed by item number (#1–#15, Drift #2/#4/#5/#6). Code comments cite these numbers. |
| [`local-dev.md`](local-dev.md) | Running the full stack locally (`npm run dev:stack` — emulators + web + seed) and troubleshooting. |
| [`beta-smoke-test.md`](beta-smoke-test.md) | ~10-min manual post-deploy pass over the core journeys — catches the domain/config drift that green CI misses. Run before inviting beta testers. |
| [`features.yaml`](features.yaml) | **The product feature catalog** — every feature: what it is, where it lives, whether it's paid, what it ties into. Machine-checked against the tree by `packages/shared/types/features.test.ts`. |
| [`features/`](features/) | One doc per gated feature — the long-form "why it's paid, where the gate is, what's still missing". |
| [`feature-gates.md`](feature-gates.md) | Gating **policy**: what earns a gate, how one gets built, and the three-way `tier` naming collision. The registry itself is `features.yaml`. |
| [`roadmap.md`](roadmap.md) / [`FEATURES.md`](FEATURES.md) | Product roadmap, and the open-core tier map (what's open source vs. commercial). |
| [`SECURITY.md`](SECURITY.md) / [`security-log.md`](security-log.md) | Security policy and the running log of security-relevant changes. |
| [`creator-onboarding.md`](creator-onboarding.md) | User onboarding flow for creators (account registration, handle reservation). |
| [`listener-reply-flow.md`](listener-reply-flow.md) | Frictionless voice response and phone verification flow for listeners. |
| [`decisions/`](decisions/) | Architecture decision records (e.g. `client-caller-split.md`). |
| [`testing/`](testing/) | Testing playbooks (e.g. `e2e-master-account.md`). |
| [`url-migration.md`](url-migration.md) | Registry of hardcoded prod URLs (append a row when a PR adds one). |

---

## Intentional architecture decisions (do not "fix" these)

These three patterns are deliberate. Each names the property it protects so a
future change can preserve it.

### 1. Route-group split — `(focus)` vs `(dashboard)`

`/settings`, `/prompts/new`, and `/onboard` live in the `(focus)` route group,
**separate** from `(dashboard)`. This is a **hard auth boundary** (recorded
decision, 2026-06-04, in [`tech-debt.md`](tech-debt.md) § Recorded decisions):
the split keeps the heavy Firebase client SDK off anonymous/public routes and
fixed an auth-boundary mismatch where sheet overlays sat above the Firebase auth
boundary.

**Before consolidating** `/settings` or `/prompts/new` down into `/dashboard/*`
(tracked as an open question in `tech-debt.md`): the consolidation may be
semantically cleaner, but it MUST preserve that boundary — don't pull anonymous
routes under a tree that loads the authenticated Firebase footprint.

### 2. Search & Filtering Architecture Split (per dashboard tab)

The three dashboard tabs search **differently on purpose** — do not unify them:

- **Replies tab → server-side, paginated.** Reply sets are unbounded (a creator
  can have thousands), so search hits `GET /api/v1/replies/search` on core-api
  (`apps/web/src/hooks/use-reply-search.ts`); scoring/projection happen
  server-side, paged via cursors.
- **People & Performance tabs → in-memory.** These are bounded datasets fetched
  once, then filtered instantly client-side with `useMemo`
  (`PeopleListPanel`, `PerformanceListPanel`) for a snappier, network-free UX.

All three fetch through the shared auth-gated query layer
(`apps/web/src/hooks/use-authed-query.ts`) so transport + auth handling are
identical even though the search *strategy* differs. "Make them consistent" would
either make People/Performance pay a needless round-trip per keystroke or make
Replies load an unbounded list into the browser.

### 3. Cross-App Anonymous Submission Handoff (embed → web)

`apps/embed` is an anonymous SPA — it deliberately **cannot** complete a reply on
its own (no auth, no heavy SDK). The flow:

1. Listener records in the embed and accepts.
2. The embed POSTs the audio **anonymously** to
   `POST /api/v1/audio/upload-pending` (rate-limited per IP) on core-api
   (`packages/embed-ui/src/components/ReplyDot.tsx` → `submitPendingEmbed`).
3. The embed redirects the **top frame** to the host app:
   `window.top.location.href = ${HOST_APP_BASE_URL}/@handle/promptId?pending=<id>`
   (origins come from `apps/embed/src/lib/config.ts`).
4. On the host (`apps/web`, same-origin), `PublicPrompt.tsx` reads `?pending=<id>`
   and auto-opens the OTP onboarding/login flow; on success the server binds the
   pending upload to the now-authenticated uid.

Why split this way: the embed stays tiny and anonymous (safe to inline on any
third-party page), while auth + the authenticated reply write happen only on the
Vox Pop origin. Don't try to complete auth inside the embed iframe.
