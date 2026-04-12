const domain = process.env.NEXT_PUBLIC_APP_DOMAIN || 'voxpop.com';

export const APP_CONFIG = {
    BASE_URL: process.env.NEXT_PUBLIC_BASE_URL || 'http://localhost:3000',
    /** Primary domain for user handles (e.g. user.voxpop.com) */
    DOMAIN: domain,
    /** App display name */
    NAME: process.env.NEXT_PUBLIC_APP_NAME || 'Vox Pop',
    /** Widget script filename (served from public/) */
    WIDGET_SCRIPT: 'widget.js',
    /** Custom element tag name for the embed widget */
    WIDGET_TAG: 'vox-pop-prompt',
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
