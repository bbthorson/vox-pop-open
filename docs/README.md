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
| [`API.md`](API.md) | High-level API architecture index pointing to core contracts and app-specific helper APIs. |
| [`tech-debt.md`](tech-debt.md) | **The single "what's left" registry** — drift, deferred migrations, open design questions. **Open items only** — move entries to the archive below when they resolve. |
| [`archive/tech-debt-resolved-2026H1.md`](archive/tech-debt-resolved-2026H1.md) | Resolved tech-debt entries with their diagnosis narratives, indexed by item number (#1–#15, Drift #2/#4/#5/#6). Code comments cite these numbers. |
| [`archive/apps-web-cloudflare-cutover.md`](archive/apps-web-cloudflare-cutover.md) | Executed cutover runbook for migrating `apps/web` to Cloudflare Workers (completed 2026-08-15). |
| [`archive/mobile-identity-cutover.md`](archive/mobile-identity-cutover.md) | Executed memo removing Firebase client SDK from `apps/mobile` (completed 2026-08-09). |
| [`archive/tech-debt-resolved-2026H2.md`](archive/tech-debt-resolved-2026H2.md) | Tech-debt entries resolved in 2026-H2 (Drift #7–#10, Next 16, Astro 7, the Gemini → Clef move, …) with their narratives. |
| [`archive/security-audit-2026-08.md`](archive/security-audit-2026-08.md) | The August 2026 dependency (`npm audit`) triage, re-triaged in September and superseded by [`security-log.md`](security-log.md) on 2026-10-10. |
| [`archive/url-migration.md`](archive/url-migration.md) | Archived registry of hardcoded prod URLs from the `voxpop.audio` cutover (finished). Current hosts: `beta-smoke-test.md` § Hosts. |
| [`local-dev.md`](local-dev.md) | Running the full stack locally (`npm run dev:stack` — PGlite + web + public + seed) and troubleshooting. |
| [`beta-smoke-test.md`](beta-smoke-test.md) | ~10-min manual post-deploy pass over the core journeys — catches domain/config drift. Also holds the current production **hosts** table. |
| [`features.yaml`](features.yaml) | **The product feature catalog** — every feature: what it is, where it lives, whether it's paid, what it ties into. Machine-checked against the tree by `packages/shared/types/features.test.ts`. |
| [`features/`](features/) | One doc per gated feature — the long-form "why it's paid, where the gate is, what's still missing". |
| [`feature-gates.md`](feature-gates.md) | Gating **policy**: what earns a gate, how one gets built, and the three-way `tier` naming collision. The registry itself is `features.yaml`. |
| [`roadmap.md`](roadmap.md) / [`FEATURES.md`](FEATURES.md) | Product roadmap, and the open-core tier map (what's open source vs. commercial). |
| [`system-api.md`](system-api.md) | The BFF's internal callback surface (`/api/v1/system/*`) for sibling services (web, telephony). |
| [`telephony-setup.md`](telephony-setup.md) | Twilio SIP connector, phone door, dedicated numbers, and call-forwarding setup. |
| [`manual-bff-deploy.md`](manual-bff-deploy.md) | Emergency runbook for manual BFF deployments when GitHub Actions is unavailable. |
| [`voice.md`](voice.md) | Brand tone of voice and editorial register for marketing and UI copy. |
| [`SECURITY.md`](SECURITY.md) / [`security-log.md`](security-log.md) | Security architecture notes (the disclosure policy is the root [`SECURITY.md`](../SECURITY.md)) and the running log of security-relevant changes. |
| [`creator-onboarding.md`](creator-onboarding.md) | User onboarding flow for creators (account registration, handle reservation). |
| [`listener-reply-flow.md`](listener-reply-flow.md) | Frictionless voice response and phone verification flow for listeners. |
| [`decisions/`](decisions/) | Architecture decision records (e.g. `client-caller-split.md`). |
| [`testing/`](testing/) | Testing playbooks (e.g. `e2e-master-account.md`). |

---

## Intentional architecture decisions (do not "fix" these)

These three patterns are deliberate. Each names the property it protects so a
future change can preserve it.

### 1. Route-group split — `(focus)` vs `(dashboard)`

`/settings`, `/prompts/new`, and `/onboard` live in the `(focus)` route group,
**separate** from `(dashboard)`. This is a **hard auth boundary** (recorded
decision, 2026-06-04, in [`tech-debt.md`](tech-debt.md) § Recorded decisions):
an unauthenticated route should not mount the authenticated providers at all,
and the split fixed an auth-boundary mismatch where sheet overlays sat above the
auth boundary. (The decision's original reason — keeping the Firebase Auth SDK
off anonymous routes — is void since identity phase 1 removed Firebase Auth;
the only Firebase left in the browser is FCM messaging, inside the
authenticated group. See `tech-debt.md` open question 7 before citing the
boundary as a bundle-weight argument.)

### 2. Search & Filtering Architecture Split (per dashboard tab)

The three dashboard tabs search **differently on purpose** — do not unify them:

- **Inbox / Replies tab → server-side, paginated.** Reply sets are unbounded (a creator
  can have thousands), so search hits `GET /api/v1/replies/search` on the BFF
  (`apps/web/src/hooks/use-reply-search.ts`); scoring/projection happen
  server-side, paged via cursors.
- **Relationships & Prompts tabs → in-memory.** These are bounded datasets fetched
  once, then filtered instantly client-side with `useMemo`
  (`PeopleListPanel`, `PerformanceListPanel`) for a snappier, network-free UX.

All three fetch through the shared auth-gated query layer
(`apps/web/src/hooks/use-authed-query.ts`) so transport + auth handling are
identical even though the search *strategy* differs. "Make them consistent" would
either make Relationships/Prompts pay a needless round-trip per keystroke or make
Replies load an unbounded list into the browser.

### 3. Cross-App Anonymous Submission Handoff (embed → public)

`apps/embed` is an anonymous SPA — it deliberately **cannot** complete a reply on
its own (no auth, no heavy SDK). The flow:

1. Listener records in the embed and accepts.
2. The embed POSTs the audio **anonymously** to
   `POST /api/v1/audio/upload-pending` (rate-limited per IP) on the BFF
   (`packages/brand-ui/src/components/ReplyDot.tsx` → `submitPendingEmbed`).
3. The embed redirects the **top frame** to the host app:
   `window.top.location.href = ${HOST_APP_BASE_URL}/@handle/promptId?pending=<id>`
   (origins come from `apps/embed/src/lib/config.ts`).
4. On the public capture host (`apps/public`, `voxpop.audio/@handle/promptId`),
   `PublicPrompt.tsx` reads `?pending=<id>` and auto-opens the OTP verification
   flow; on success the server binds the pending upload to the now-authenticated uid.

Why split this way: the embed stays tiny and anonymous (safe to inline on any
third-party page), while auth + the authenticated reply write happen only on the
Vox Pop origin. Don't try to complete auth inside the embed iframe.
