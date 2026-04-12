/**
 * App-wide constants for the mobile app.
 * Mirror of apps/web/src/config/app.ts — keep in sync.
 */
const domain = process.env.EXPO_PUBLIC_APP_DOMAIN || 'voxpop.app';

export const APP_CONFIG = {
    DOMAIN: domain,
    SIP_DOMAIN: process.env.EXPO_PUBLIC_SIP_DOMAIN || `sip.${domain}`,
    NAME: process.env.EXPO_PUBLIC_APP_NAME || 'Vox Pop',
    BASE_URL: process.env.EXPO_PUBLIC_API_URL || 'http://localhost:3000',
} as const;
