# Handle-rename Orphan Doc — Fix Plan

> **Status:** Plan, no code yet. Fix shape known; small targeted PR.
> **Owner:** Follow-up to PR #380.
> **Scope:** `apps/core-api/src/adapters/inbound/rest/users-me.ts` only.

---

## 1. Bug

`POST /api/v1/users/me/handle` (formerly `/api/v1/handles/claim`) reserves the new handle but never deletes the old `handles/{oldHandle}` doc. A user who renames from `alice` → `alice2` leaves the `alice` doc orphaned in Firestore, permanently flagged as owned by their UID — no one else can ever claim it, including the user themselves if they want to rename back.

Flagged by Gemini on PR #380 (HIGH severity); rejected in that PR because it predates the rename and was preserved verbatim. Captured in `project_handle_rename_orphan_bug.md` memory.

---

## 2. Fix

Inside the `db.runTransaction` block in `apps/core-api/src/adapters/inbound/rest/users-me.ts` `POST /handle`:

1. Read the user doc FIRST in the transaction: `const userDoc = await t.get(userRef); const oldHandle = userDoc.data()?.handle;`
2. Do the existing new-handle reservation logic.
3. After the user-doc update, if `oldHandle && oldHandle !== handle`, `t.delete(db.collection('handles').doc(oldHandle));`

All inside the same transaction — handle release and reclaim must be atomic with the user-doc pointer update.

---

## 3. Out of scope (intentional)

- **Org-slug pre-check refactor.** Gemini also suggested moving the org-slug cross-check inside the transaction callback. The Firestore Admin SDK doesn't support collectionGroup/where queries inside transactions; the existing pattern (pre-check, accept narrow race) is the correct shape. Add a more explicit comment in the code so future-Gemini stops flagging it.
- **Backport to apps/web.** The apps/web copy at `apps/web/src/app/api/v1/users/me/handle/route.ts` was deleted in PR #383 (dead-code sweep). Nothing to backport.

---

## 4. Tests

Add two tests to `apps/core-api/src/adapters/inbound/rest/users-me.test.ts`:

1. **Rename deletes old handle doc.** Pre-seed `handles/alice` (uid=u1) + `users/u1` (handle=alice). POST `/handle` with `{handle: 'alice2'}` as u1. Assert: `handles/alice2` exists (uid=u1), `handles/alice` does NOT exist, `users/u1.handle === 'alice2'`.
2. **Re-claim same handle is a no-op on the handle doc.** Pre-seed `handles/alice` (uid=u1). POST `/handle` with `{handle: 'alice'}` as u1. Assert: `handles/alice.createdAt` unchanged (we preserve the original timestamp).

---

## 5. Effort

~30 minutes including tests. Single small PR.
