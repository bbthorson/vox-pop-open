// Default matches the live domain. It used to be `voxpop.com`, which we do not
// own — and because `.env.production` never set NEXT_PUBLIC_APP_DOMAIN, that
// default shipped, putting sales@/support@voxpop.com on every page.
const domain = process.env.NEXT_PUBLIC_APP_DOMAIN || 'voxpop.audio';

export const APP_CONFIG = {
    BASE_URL: process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000',
    /**
     * Public capture host (apps/public — the `prompts.` host) that serves the
     * prompt pages (`/@handle/promptId`) and oEmbed unfurls.
     *
     * NOTE: this is NOT where the landing-page demo widget loads from. `prompts.`
     * carries the responder session cookie, so its `?mode=embed` pages are
     * `frame-ancestors`-locked to the embed origin only (clickjacking control in
     * apps/public/src/middleware.ts) — a third-party page (including this
     * marketing apex) framing them is refused. The demo loads the widget from
     * EMBED_BASE_URL instead; see below.
     *
     * Defaults to the local apps/public dev port (:3002), consistent with
     * BASE_URL's localhost default; the production value comes from
     * `.env.production` (NEXT_PUBLIC_PUBLIC_BASE_URL), same as BASE_URL.
     */
    PUBLIC_BASE_URL: (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || 'http://localhost:3002').replace(/\/+$/, ''),
    /**
     * Embed widget host (apps/embed — the `embed.voxpop` host). This is the
     * chrome-less, cookie-less recorder app that is safe to frame from any
     * origin, and the only origin `prompts.` allows to frame its `?mode=embed`
     * pages. The landing-page demo widget (`widget.js` + `<vox-pop-prompt>`)
     * loads from here so it behaves exactly like the snippet a creator pastes on
     * their own site. Defaults to the local apps/embed Vite dev port (:5173).
     */
    EMBED_BASE_URL: (process.env.NEXT_PUBLIC_EMBED_BASE_URL || 'http://localhost:5173').replace(/\/+$/, ''),
    /** Primary domain for user handles (e.g. user.voxpop.com) */
    DOMAIN: domain,
    /** App display name */
    NAME: process.env.NEXT_PUBLIC_APP_NAME || 'Vox Pop',
    /** Widget script filename (served from public/) */
    WIDGET_SCRIPT: 'widget.js',
    /** Custom element tag name for the embed widget */
    WIDGET_TAG: 'vox-pop-prompt',
    /**
     * THIS site's own public origin (the marketing apex). Distinct from
     * BASE_URL, which is the *inbox* — pointing metadata at BASE_URL made the
     * marketing site declare inbox.voxpop.audio as its canonical base, so every
     * relative OG/canonical URL resolved to the wrong origin (fixed 2026-07-28).
     *
     * Defaults to the localhost dev port for this app (:3001, per README).
     */
    SITE_URL: (process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3001').replace(/\/+$/, ''),
    /**
     * Docs site for **Antiphony** — the open-source audio call-and-response
     * layer Vox Pop is built on (Astro Starlight, deployed from the standalone
     * `bbthorson/antiphony` repo).
     *
     * ⚠️ This is NOT a Vox Pop API reference, and Vox Pop is NOT open source.
     * A public Vox Pop API is on the roadmap; until it ships, don't link
     * "our API docs" anywhere — there aren't any. Note `.dev`: `antiphony.com`
     * belongs to an unrelated third party. Override via NEXT_PUBLIC_DOCS_URL.
     */
    DOCS_URL: process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.antiphony.dev',
    /** Contact email for sales inquiries */
    SALES_EMAIL: process.env.NEXT_PUBLIC_SALES_EMAIL || `sales@${domain}`,
    /** Contact email for support and privacy inquiries */
    SUPPORT_EMAIL: process.env.NEXT_PUBLIC_SUPPORT_EMAIL || `support@${domain}`,
    /** No-reply email for transactional messages */
    NOREPLY_EMAIL: process.env.NEXT_PUBLIC_NOREPLY_EMAIL || `noreply@${domain}`,
    /** Default organization every user is auto-added to */
    DEFAULT_ORG_ID: process.env.NEXT_PUBLIC_DEFAULT_ORG_ID || 'org_voxpop_default',
    /** Default organization display name */
    DEFAULT_ORG_NAME: process.env.NEXT_PUBLIC_DEFAULT_ORG_NAME || 'Vox Pop',
    /** Default organization URL slug */
    DEFAULT_ORG_SLUG: process.env.NEXT_PUBLIC_DEFAULT_ORG_SLUG || 'voxpop',
} as const;
