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
    *   Links like "Get Started" point to `/dashboard` or `/login` on the main app origin (`inbox.voxpop.com`). 
    *   The app's router middleware on `inbox.voxpop.com` handles auth challenges and session redirection, keeping the marketing bundle lightweight.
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
Deploys to Firebase Hosting under the apex domain `voxpop.com` (using the `vox-pop-simple` Hosting site target).
*   Configured in the root `firebase.json` under the `marketing` target.
*   Deployment commands: `firebase deploy --only hosting:marketing` (managed by CI workflows).
