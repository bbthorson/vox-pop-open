const domain = process.env.NEXT_PUBLIC_APP_DOMAIN || 'voxpop.com';
const publicBaseUrl = (process.env.NEXT_PUBLIC_PUBLIC_BASE_URL || 'https://prompts.voxpop.audio').replace(/\/+$/, '');
const embedBaseUrl = (process.env.NEXT_PUBLIC_EMBED_BASE_URL || 'https://embed.voxpop.audio').replace(/\/+$/, '');
const inboxBaseUrl = (process.env.NEXT_PUBLIC_INBOX_BASE_URL || 'https://inbox.voxpop.audio').replace(/\/+$/, '');

export const APP_CONFIG = {
    BASE_URL: process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000',
    /**
     * Public capture surface (apps/public — the `prompts.` host). Distinct from
     * BASE_URL (the inbox/dashboard origin this app runs on): the public prompt
     * page `/@handle/promptId` is served by apps/public, so share links must
     * point here, not at the dashboard origin. Override per-env via
     * NEXT_PUBLIC_PUBLIC_BASE_URL; the apex (`voxpop.com`) takes over at the
     * phase-7 cutover. (A per-user custom domain from settings would layer on
     * top of this.)
     */
    PUBLIC_BASE_URL: publicBaseUrl,
    /**
     * Public host without scheme, for *displaying* a user's public URL
     * (`PUBLIC_HOST/@handle`). Kept in lockstep with PUBLIC_BASE_URL so the URL
     * shown in settings/onboarding matches the one the Share button produces —
     * and points at a host that's actually live (unlike the apex `DOMAIN`, which
     * isn't until the phase-7 cutover).
     */
    PUBLIC_HOST: publicBaseUrl.replace(/^https?:\/\//i, ''),
    /**
     * Embed widget host (apps/embed — the `embed.voxpop` host): the chrome-less,
     * cookie-less recorder app that is safe to frame from ANY origin. This is the
     * canonical embeddable URL (`EMBED_BASE_URL/@handle/promptId`) — what oEmbed
     * unfurls and third-party `<iframe>`s must point at. `prompts.` carries the
     * responder session cookie, so its `?mode=embed` pages are frame-locked to
     * this origin (clickjacking control in apps/public/src/middleware.ts) and
     * are NOT framable cross-origin. Override per-env via NEXT_PUBLIC_EMBED_BASE_URL.
     */
    EMBED_BASE_URL: embedBaseUrl,
    /**
     * Inbox / dashboard origin (apps/web — the `inbox.` host). This is the app
     * that owns `/login`, `/dashboard`, `/settings` and `/prompts/*`.
     *
     * apps/web itself runs ON this origin, so there `BASE_URL === INBOX_BASE_URL`
     * and relative links work. The other surfaces (apps/public, apps/embed) are
     * SEPARATE origins whose `BASE_URL` is their own host — a relative `/login`
     * there resolves against `prompts.`/`embed.`, which serve no such route (it
     * falls through to the `[handle]` catch-all and 404s). Any cross-app
     * navigation from those surfaces MUST be an absolute URL built from this
     * value, and rendered as a plain `<a>` rather than a `next/link` (there is no
     * shared router across origins).
     *
     * Override per-env via NEXT_PUBLIC_INBOX_BASE_URL.
     */
    INBOX_BASE_URL: inboxBaseUrl,
    /** Primary domain for user handles (e.g. user.voxpop.com) */
    DOMAIN: domain,
    /** App display name */
    NAME: process.env.NEXT_PUBLIC_APP_NAME || 'Vox Pop',
    /** Widget script filename (served from public/) */
    WIDGET_SCRIPT: 'widget.js',
    /** Custom element tag name for the embed widget */
    WIDGET_TAG: 'vox-pop-prompt',
    /**
     * Canonical developer / open-core docs site. The open core graduated to the
     * standalone Antiphony repo, which owns its own docs (docs.antiphony.dev) —
     * Vox Pop no longer hosts a docs surface (`docs.voxpop.*` was dropped in the
     * voxpop.audio cutover, see docs/url-migration.md). apps/web is an example
     * app on that core, so developer-facing doc links point at Antiphony's docs.
     * Override via NEXT_PUBLIC_DOCS_URL.
     */
    DOCS_URL: process.env.NEXT_PUBLIC_DOCS_URL || 'https://docs.antiphony.dev',
    /**
     * Canonical marketing site (apps/marketing static export, served at the
     * apex voxpop.audio on Cloudflare Pages). apps/web no longer hosts marketing pages
     * — the (marketing) route group was removed in the apex→marketing cutover
     * (docs/url-migration.md). Cross-links from the app shell (footer/header
     * For Creators/Networks/Pricing/Help/Open + legal Privacy/Terms) point
     * here. The `*.web.app` default stays valid as a fallback override.
     */
    MARKETING_URL: (process.env.NEXT_PUBLIC_MARKETING_URL || 'https://voxpop.audio').replace(/\/$/, ''),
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
