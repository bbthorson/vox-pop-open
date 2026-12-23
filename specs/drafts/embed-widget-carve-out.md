# Embed Widget Carve-Out — Design Sketch

> **Status:** Phase 1 shipped — `apps/embed/` (Vite + React) and `packages/brand-ui/` (shared UI) both exist. Phases 2–4 deferred.
> **Owner:** Open-core work. ~~The embed bundle ships alongside `vox-pop-core`~~ — superseded 2026-10-18: the embed is published as its own one-way mirror, `bbthorson/vox-pop-embed`. See [`../archive/embed-open-source-mirror.md`](../archive/embed-open-source-mirror.md); the publishing parts of this sketch no longer apply. Since 2026-12-23 the whole monorepo is public and the mirror is retired.
> **Scope:** `apps/embed/` workspace, `packages/brand-ui/` (shared UI), plus minimal apps/web changes.

---

## 1. Goal

Today's embed widget lives at `apps/web/src/components/public/` and is bundled with apps/web. Anyone using the open core API directly (without the hosted product) has no widget. The carve-out moves the widget into the open-core repo so:

- API-only users can create a prompt and get an embeddable snippet.
- The widget bundle is hosted from the docs site (or a sibling subdomain).
- The widget is configurable: API endpoint, auth strategy, theme.

**Success criterion:** A self-hoster runs core-api at their own URL, creates a prompt via the API, copies a `<script>` + `<vox-pop-widget>` snippet, drops it on their site, and visitors can leave audio replies.

---

## 2. The auth-flow problem (the actual hard part)

The widget is JS that runs on a *third-party* site. When a visitor wants to leave a reply:

- They need to record audio.
- They need to identify themselves (or reply anonymously).
- Audio uploads need to go somewhere.
- The Reply record needs to be created.

Browser security model:
- Cookies are per-origin. Widget on `randomcreatorsite.com` can't share cookies with anything else.
- Auth typically requires popup → OAuth → callback → token. That happens on a specific origin.

Three auth paths, in increasing complexity:

### 2a. Anonymous-only (v1)

The widget posts to `POST /api/v1/audio/upload-pending` (the existing anonymous endpoint), creates a one-time pseudonymous reply via the embed-redirect flow. No persistent identity for the replier. Phone-number-as-identity if the creator has IVR configured.

**Pros:** Ships today, zero new architecture.
**Cons:** Replier can't see/manage their replies later — they're identified by phone or anonymous-only.

### 2b. OAuth popup to a chosen identity origin

The widget opens a popup to `voxpop.phonicfactory.com/auth/embed-login` (or a self-hoster-configured URL), user signs in, popup posts the token back via `postMessage`. The widget uses that token to POST to core-api.

**Pros:** Persistent identity. Replier can manage replies. Works for both hosted and self-hosted.
**Cons:** Each creator/operator picks an identity origin. Apps/web users get voxpop.phonicfactory.com; self-hosters configure their own.

### 2c. AT Protocol sign-in (long term)

Replier signs in with their AT Proto handle at their own PDS. Returns a token bound to their DID. Federated and self-sovereign.

**Pros:** Aligned with the open-core/AT-Proto direction. No central identity provider.
**Cons:** Requires AT Proto OAuth integration. Replier UX needs explaining ("what's a handle? a PDS?").

---

## 3. Phased plan

### Phase 1: Carve out the widget bundle (anonymous-only)

- Create `apps/embed/` workspace (Vite, builds to a single bundled JS).
- Move/copy the widget components from `apps/web/src/components/public/` to `apps/embed/src/`.
- Create `packages/brand-ui/` for shared components (audio recorder, transport, etc.) consumed by both `apps/embed/` and `apps/web`.
- The widget configures via attributes: `<vox-pop-widget api-url="https://api.example.com" prompt-id="abc"></vox-pop-widget>`.
- Auth: anonymous-only via existing `/api/v1/audio/upload-pending`.
- Host: Firebase Hosting target on the docs site (`widget.phonicfactory.com` or `docs.phonicfactory.com/widget.js`).
- Both these subtrees get added to the auto-sync glob; the public repo gains `apps/embed/` and `packages/brand-ui/`.

### Phase 2: Snippet generator UI

- Page in the docs site at `docs.phonicfactory.com/embed-builder` (or in apps/web at `/embed-builder` for hosted users).
- Form: paste prompt URL or prompt ID → renders the snippet to copy.
- For self-hosters: form additionally captures the API URL and renders the snippet with that URL baked in.

### Phase 3: OAuth-popup auth path

- Add `/auth/embed-login` route on apps/web (and parity on self-hoster origins).
- Widget gets `auth-origin` attribute; default to hosted product URL.
- popup → postMessage flow.

### Phase 4: AT Protocol sign-in

- Long-term; depends on `specs/4c-atproto-prompts.md` foundation.

---

## 4. Sequencing

Phase 1 unblocks self-hosters and gives the docs site something concrete to publish. Phases 2-4 layer value on top without changing the foundation.

Phase 1 is the natural follow-up to the open-core surface cleanup — the surface is principled, now the consumer needs to exist.

---

## 5. Open questions

- **Widget styling.** Today's embed is Tailwind-themed. The carve-out either ships Tailwind in the bundle (size) or moves to vanilla CSS / CSS-in-JS for the brand-ui package.
- **Browser support floor.** Recorder uses MediaRecorder; safe for ~95% of browsers. State this explicitly in docs.
- **Where does the bundle live?** Firebase Hosting on the docs site is the leading candidate (no new vendor, free, fits the docs-deploy story). Alternatives: jsdelivr (CDN backed by GitHub releases), Cloudflare R2 (paid but performant).

---

## 6. Out of scope (intentional)

- **Mobile equivalent.** Mobile is its own native client; the widget concept doesn't apply.
- **WordPress / Webflow plugins.** Wrappers on top of the widget — separate work once the widget itself exists.
- **Customization API.** Themed widget customization (colors, fonts) — could be a Phase 5; not in the carve-out itself.

---

## 7. Effort

Phase 1 alone is ~2-3 days of focused work (Vite scaffold, component move, packages/brand-ui extraction, bundle config, host setup). Hard to estimate beyond phase 1 without committing to an auth direction.
