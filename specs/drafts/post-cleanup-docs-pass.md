# Post-Cleanup Documentation Pass — Plan

> **Status:** Plan, no code yet. Coordinated single PR after PRs #378/#380/#382/#383 are all merged.
> **Owner:** Final step of the open-core surface cleanup sequence.
> **Scope:** Documentation only — no code or schema changes.

---

## 1. Goal

After the 3-PR surface cleanup plus the dead-code sweep, the actual `/api/v1/*` surface no longer matches what the architecture docs, public docs site, and internal references describe. Update everything so the docs reflect the shipped reality.

**Success criterion:** A new contributor reading the docs gets a correct picture of which endpoints exist, where they live, and how the apps/web and core-api split works in 2026.

---

## 2. Files to touch

### Architecture + migration

- **`specs/architecture.md`** — endpoint-family list, two-backend topology recap, what's in core-api vs apps/web.
- **`specs/decoupling-migration.md`** — add a "Phase 4d: surface cleanup complete" section describing the final surface (`/auth`, `/users`, `/prompts`, `/replies`, `/audio`, `/rss`, `/resolve`).
- **`specs/auth-architecture.md`** — verify the `/users/me/handle` rename and any other URL changes are reflected.

### Internal API reference

- **`docs/API.md`** — single source of truth for apps/web's API surface (the proprietary/composed endpoints). Already touched in #380; sanity-check after the dead-code sweep removed many entries.
- **`docs/openapi.yaml`** — already touched in #380 and #382; verify completeness and that the `docs-coverage.test.ts` still passes.

### Public docs site (`bbthorson/vox-pop-core`)

Direct commits to the public repo (root + `docs/` are public-only — auto-sync doesn't touch them):

- **`docs/src/content/docs/introduction/overview.md`** — endpoint-family list at the bottom.
- **`docs/src/content/docs/introduction/architecture.md`** — finalize past the stub.
- **`docs/src/content/docs/api/overview.md`** — replace placeholder with the 7-namespace summary; mark per-endpoint reference as "coming soon when @hono/zod-openapi lands."
- **`docs/src/content/docs/self-hosting/quick-start.md`** — verify endpoint examples (especially the `curl` smoke test) still reference live URLs.
- **`docs/src/content/docs/self-hosting/configuration.md`** — verify the env-var table.

### READMEs

- **Root `README.md`** (private repo) — sanity check; probably fine.
- **`apps/core-api/README.md`** — endpoint inventory in the "Status" section is stale; update to reflect the final 7 namespaces.
- **`bbthorson/vox-pop-core/README.md`** (public) — should already match; verify.

### Project memory + agent context

- **`CLAUDE.md`** — agent navigation guide; verify it still points at the right specs.
- **`.claude/projects/.../memory/MEMORY.md`** — update the open-core-cleanup project memory's "PR sequence" field to reflect what actually shipped (PRs 1, 2, 3, dead-code sweep). Mark sequence as done.

---

## 3. Process

One PR on private master, one direct-commit push to public-repo `main`. Both happen the same day so the docs are coherent.

Dry-run check:
- `grep -rn "/api/v1/handles\|/api/v1/uploads\|/api/v1/onboarding\|/api/v1/notifications\|/api/v1/people\|/api/v1/organizations" specs/ docs/ apps/*/README.md` — every match is either a "this is gone now, replaced by X" historical note or needs updating.

---

## 4. Out of scope

- **Auto-generated API reference (Scalar + zod-openapi).** That's its own draft (`openapi-generation.md`). The docs-pass references it but doesn't depend on it.
- **Embed widget docs.** Has its own draft. Add to docs site once that work lands.
- **AT Protocol prompts docs.** Handled by `specs/4c-atproto-prompts.md` when that work activates.

---

## 5. Effort

~2-3 hours. Mostly mechanical search-and-replace plus a half-hour of polish on the architecture overview.
