# @vox-pop/marketing

Static marketing website for Vox Pop. Decoupled entirely from Firebase Admin, database, and auth dependencies to ensure fast load speeds, high SEO ranking, and cheap hosting footprints.

---

## 1. Directory Structure

*   `src/app/`: Static Next.js pages (Landing, Pricing, Terms, Privacy, and Help slugs).
*   `src/components/`: Pure presentational components and landing section layout cards.
*   `src/content/`: Static markdown pages or content blocks.
*   `src/config/`: App metadata configuration.

---

## 2. Technical Design

*   **Static Export**: Configured in `next.config.mjs` with `output: 'export'`. Running `next build` compiles all routes into static HTML/CSS files in the `out/` directory.
*   **Decoupled Auth**: Imports to Firebase Client SDK or Firebase Admin are strictly banned by local ESLint rules.
    *   Links like "Get Started" point to `/dashboard` or `/login` on the main app origin (`inbox.voxpop.audio`, i.e. `APP_CONFIG.BASE_URL`).
    *   The app's router middleware on `inbox.voxpop.audio` handles auth challenges and session redirection, keeping the marketing bundle lightweight.
    *   **These MUST be absolute app-origin URLs.** A bare `/login` or `/docs` resolves against the marketing apex, where no such route exists — that shipped as seven live 404s until the 2026-07-28 audit. CTA hrefs are built from `APP_CONFIG.BASE_URL` in `content/landingCopy.ts` and `content/plans.ts`, and rendered with a plain `<a>` rather than `next/link`.
*   **Design Tokens**: Consumes Tailwind configuration and styles from the shared `@vox-pop/design-tokens` package.

---

## 3. Local Development

To run the marketing site locally on port `3001`:

```bash
# Install dependencies if not done at root
npm install

# Run the local Next.js server
npm run dev
```

### Static Compilation
To build and verify the static export payload:

```bash
# Compiles pages and exports static HTML files to /out
npm run build
```

---

## 4. Deployment

Serves the apex domain **`voxpop.audio`**. Two workflows publish this app in
parallel (a holdover from the voxpop.audio cutover):

*   **Cloudflare Pages** — `.github/workflows/deploy-marketing-cloudflare.yml`,
    project `vox-pop-marketing`, direct upload from `out/`. **This is what
    actually serves `voxpop.audio` today** (the apex answers with
    `server: cloudflare`), so `public/_headers` — a Cloudflare Pages file — is
    live config, not dead weight.
*   **Firebase Hosting** — `.github/workflows/deploy-marketing.yml`, the
    `marketing` target in the root `firebase.json` (site `vox-pop-simple`).
    `firebase deploy --only hosting:marketing`.

### Content and claim discipline

Copy lives in `src/content/` (`landingCopy.ts`, `helpCopy.ts`, `plans.ts`), not
in the page components. Before adding a product claim, read the header comment in
`landingCopy.ts`. The short version:

*   **Vox Pop is not open source.** *Antiphony* — the audio call-and-response
    layer underneath — is, with its own docs at `docs.antiphony.dev`. Never
    describe Vox Pop as open core or self-hostable.
*   **Nothing marked `comingSoon` in `plans.ts` may appear in the present tense.**
*   **No published RSS feed and no bulk data export** exist. Both are tracked in
    [`docs/tech-debt.md`](../../docs/tech-debt.md) § Data export.
