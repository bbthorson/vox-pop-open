# Signed URL Migration Plan

## Problem

All audio files in Firebase Storage (prompts, replies) are world-readable via direct URLs. This means:
- Archived/deleted prompts remain accessible if someone has the URL
- No ability to make content private or time-limited
- No access logging on who downloads audio

## Goal

Replace public Storage rules with Signed URLs generated server-side, enabling:
- Time-limited access (e.g., 1-hour expiry)
- Private/archived content that stops being accessible
- Future: per-user access control, download tracking

## Migration Strategy

### Phase 1: API Proxy (Low Risk)

1. **Add a new API route** `GET /api/v1/audio/[type]/[id]` that:
   - Resolves the Storage path from Firestore metadata (prompt or reply doc)
   - Checks access: prompt is `live`, or user is author/org member
   - Generates a short-lived Signed URL via Admin SDK (`getSignedUrl({ action: 'read', expires: Date.now() + 60 * 60 * 1000 })`)
   - Returns a 302 redirect to the Signed URL

2. **Update `audioUrl` references** in API responses to point to the proxy route instead of raw Storage URLs

3. **Storage rules remain public** during this phase (backwards compatible)

### Phase 2: Lock Down Storage

1. **Update `storage.rules`** to require authentication for reads:
   ```
   allow read: if request.auth != null;
   ```

2. **Update the audio proxy** to handle unauthenticated public page access by generating Signed URLs server-side (since public pages already use Admin SDK)

3. **Service worker cache** may need updated cache keys since URLs will change on each request

### Phase 3: Access Control

1. Add `visibility` field to prompt/reply schemas (`public`, `private`, `archived`)
2. Audio proxy checks visibility before generating URLs
3. Archived prompts return 403 instead of audio

## Files Affected

- `storage.rules` — restrict reads
- `apps/web/src/app/api/v1/audio/` — new proxy route
- `apps/web/src/services/prompts.ts` — URL transformation
- `apps/web/src/services/replies.ts` — URL transformation
- `apps/web/public/sw.js` — cache strategy for redirected audio URLs
- `packages/shared/` — schema changes for visibility field (Phase 3)

## Risks

- **Breaking existing bookmarked/shared audio URLs** — Phase 1 mitigates this by keeping Storage public initially
- **Latency** — Signed URL generation adds ~50ms per request; 302 redirect adds one round-trip
- **Service worker caching** — Signed URLs have unique query params, defeating cache. May need to strip signatures for cache keys
