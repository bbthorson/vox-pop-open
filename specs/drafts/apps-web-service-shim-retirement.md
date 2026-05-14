# apps/web Service Shim Retirement — Design Sketch

> **Status:** Design sketch, decision pending. Original "Large" scope of the dead-code sweep, deferred because it requires non-trivial refactor work.
> **Owner:** Future cleanup, not load-bearing.
> **Scope:** `apps/web/src/services/{users,prompts,replies,storage,hydration}.ts` and `apps/web/src/lib/api/server-proxy-inprocess.ts`.

---

## 1. Goal

apps/web today still keeps service-shim files (`users.ts`, `prompts.ts`, `replies.ts`, `storage.ts`, `hydration.ts`) that re-export from `@vox-pop/core` and back the in-process serverProxy fallback at `server-proxy-inprocess.ts`. After the dead-code sweep (PR #383), these shims have only a few live consumers:

- **IVR / Twilio webhook handlers** (`apps/web/src/services/ivr/`) — real-time, apps/web-only, calls prompts/replies/users during a phone call.
- **oembed route** (`apps/web/src/app/api/oembed/`) — calls prompts.
- **public RSS feed route** (`apps/web/src/app/(public)/feeds/[handle]/rss/`) — calls prompts.
- **`/api/v1/organizations/[orgId]/prompts`** (apps/web-only route post-PR-#380) — calls prompts.
- **`serverProxy-inprocess.ts`** — the RSC fallback when `CORE_API_BASE_URL` is unset.

Retiring the shims means refactoring all of these to use HTTP serverProxy (calls to core-api). The reward: apps/web becomes a *pure* HTTP client of core-api, and Phase 4a is structurally complete (no in-process service path).

---

## 2. The IVR problem

IVR is the load-bearing concern. The current handler shape:

```
Twilio webhook → apps/web Route Handler → in-process promptService.getPromptData(...)
              → in-process userService.getUserData(handle)
              → in-process replyService for inbox-prompt fallback
```

Refactored to HTTP, every IVR webhook call becomes:

```
Twilio webhook → apps/web Route Handler → HTTP GET core-api/api/v1/prompts/{id}
                                        → HTTP GET core-api/api/v1/users/{handle}
                                        → ...
```

Per-call latency goes from ~10ms (in-process Firestore) to ~50-200ms (HTTP round trip + Firestore). Twilio's webhook timeout is 15s, so latency budget isn't a hard block — but for a SIP "press 1 for inbox" flow where the user is waiting on the call, perceived responsiveness matters. Need to measure before committing.

**Open question:** is IVR even the long-term direction? The user has flagged that mobile is "far from production ready and we'll be making some pretty significant changes." If IVR is also up for re-think, this retirement could be punted until that re-think happens.

---

## 3. Phased approach

Three sub-PRs, each independently shippable:

### PR 1: oembed + public RSS feed + organizations/prompts

The non-IVR consumers. Refactor each to use `serverProxy.prompts.getPromptData(...)` (via HTTP impl). Once these are off the in-process shim, the shim only serves IVR + the inprocess fallback.

Tradeoff per route:
- **oembed:** widely-cached, latency tolerable (~100ms acceptable for an oembed lookup that's cached at the consumer side).
- **public feeds RSS:** request-time-cached for ~5 min via Next.js Data Cache; HTTP latency is fine.
- **organizations/[orgId]/prompts:** dashboard route, latency-sensitive but already not real-time.

### PR 2: IVR refactor

Convert IVR handlers to HTTP serverProxy. Measure call-flow latency on a real Twilio call. If acceptable, ship. If not, defer.

Alternative: keep IVR on in-process services but pull them into a separate `apps/web/src/services/ivr/-internal/` namespace that's explicitly NOT a shim of @vox-pop/core — copy what's needed inline, treat IVR as its own bundled domain. Cleaner ownership but more code duplication.

### PR 3: retire shims + in-process serverProxy

Delete `apps/web/src/services/{users,prompts,replies,storage,hydration}.ts`. Delete `apps/web/src/lib/api/server-proxy-inprocess.ts`. Refactor `serverProxy.ts` to be HTTP-only.

`CORE_API_BASE_URL` becomes a hard requirement. Update `.env.example`, README, CLAUDE.md. Mention in CLAUDE.md that the dev workflow is "always run core-api alongside apps/web."

---

## 4. Decision

**Don't start this until:**
1. The user is settled on IVR's future (current direction vs deprecation vs rewrite).
2. There's a concrete reason to retire (e.g., the in-process path is causing actual bugs, not just architectural impurity).

The dead-code sweep (#383) covered the genuinely-dead surface. The remaining service shims are *architecturally impure* but functionally fine. Not worth the IVR-latency risk for a cleanup that doesn't unblock anything.

---

## 5. If we do it: effort estimate

- PR 1: ~4 hours (3 routes × refactor + test updates).
- PR 2: ~1 day (IVR refactor + real-call latency testing).
- PR 3: ~2 hours (mechanical deletions + verification).

Total: ~2 days. Not urgent.
