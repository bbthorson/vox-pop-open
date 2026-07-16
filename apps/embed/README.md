# @vox-pop/embed (Vite Widget Client)

A standalone Vite + React single-page application serving the chrome-less prompt iframe embed. 

---

## Purpose & Boundaries

The embed widget is hosted cross-origin at `embed.voxpop.audio` and rendered inside host iframes (typically `340px–480px` wide).
1. **Interactive voice capture**: Renders the prompt display and records listener replies anonymously.
2. **Modular primitives**: Composes layout from the framework-portable package `@vox-pop/embed-ui`.
3. **Cross-Origin upload**: Posts pending audio uploads directly to the Hono BFF.

---

## Environment Variables

Build-time configurations are specified in `.env.production`:

*   **`VITE_VOXPOP_API_BASE_URL`**: Target origin of the Hono BFF service where the uploads and authentication verification endpoints are hosted.
*   **`VITE_HOST_APP_BASE_URL`**: Target origin of the web client (`prompts.voxpop.audio`) that completes the onboarding/verification redirect handoff.

---

## Development & Operations

### Run locally
```bash
npm run dev -w @vox-pop/embed
```

### Build for Production
Compiles static assets into the `dist/` directory, ready to deploy to your static CDN (Firebase Hosting or Cloudflare Pages):
```bash
npm run build -w @vox-pop/embed
```
