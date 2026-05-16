# apps/web Service Shim Retirement — Design Sketch

> **Status:** SUPERSEDED by [`specs/data-separation.md`](../data-separation.md) (2026-05-14).
> **Original goal:** make apps/web a *pure* HTTP client of core-api by deleting `apps/web/src/services/{users,prompts,replies,storage,hydration}.ts` and `server-proxy-inprocess.ts`.
> **Why superseded:** that goal is wrong under the three-tier model.

---

## What the data-separation spec changed

The retirement draft assumed Phase 4a's end state was "apps/web has no in-process service layer." The three-tier data-separation model (doors / enrichments / clients) rejects that:

- apps/web is a tier-3 client, but it also embeds a tier-3-physical / tier-2-logical web-recording door.
- For features that need **enrichment orchestration** (people/CRM, organizations, reply notes), apps/web's service layer is the *legitimate* place to fan out to core-api (for the primitive) + tier-2 data (for the enrichment) and merge.
- `server-proxy-inprocess.ts` is therefore NOT a fallback for retirement — it's the primary path for any hybrid method.

So the retirement draft's PR 3 ("Delete apps/web service files, refactor serverProxy to be HTTP-only") is wrong. Those files stay.

## What's still valid

The non-enrichment shims **CAN** still be migrated off in-process Firestore. PR 1 from the retirement draft applies cleanly:

- `oembed` route — calls `promptService.getPromptData` for primitive lookup only. No enrichment fanout. → migrate to HTTP serverProxy.
- public RSS feed (`/feeds/[handle]/rss`) — same shape. → migrate to HTTP serverProxy.
- `/api/v1/organizations/[orgId]/prompts` — same shape. → migrate to HTTP serverProxy.

The "PR 2: IVR refactor" piece is also still relevant but the destination is now **relocate IVR to `apps/telephony/`** (per data-separation § 5), not "make IVR a HTTP client."

## Action

Leave this draft as historical context; do not implement its PR 3. When the apps/web service-layer code does change, the framing is now "make orchestration explicit per the data-separation rules" rather than "retire the shim."
