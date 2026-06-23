const domain = process.env.NEXT_PUBLIC_APP_DOMAIN || 'voxpop.com';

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
     * Canonical developer / open-core docs site (Astro Starlight, deployed
     * from the public mirror `vox-pop-core/docs/`). apps/web is an example
     * app built on the open core, so all developer-facing doc links point
     * here rather than hosting a duplicate API reference in-app. Custom
     * domain is the nested `https://docs.voxpop.phonicfactory.com` (see
     * docs/url-migration.md); the `*.web.app` default stays valid as a
     * fallback override via NEXT_PUBLIC_DOCS_URL.
     */
    DOCS_URL: process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.voxpop.phonicfactory.com',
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
