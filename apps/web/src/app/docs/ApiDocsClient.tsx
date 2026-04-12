'use client';

import { ApiReferenceReact } from '@scalar/api-reference-react';
import '@scalar/api-reference-react/style.css';
import { APP_CONFIG } from '@/config/app';

export default function ApiDocsClient() {
    return (
        <div className="w-full bg-background text-foreground">
            <ApiReferenceReact
                configuration={{
                    spec: {
                        url: '/api/docs/spec',
                    },
                    theme: 'alternate',
                    darkMode: true,
                    hideModels: true,
                    customCss: `
                        /* ── Dark mode (default) ──
                         * Brand primary: #F65831 — hsl(12 92% 58%) from globals.css
                         * See config/brand.ts for canonical values
                         */
                        .dark-mode {
                            --scalar-color-1: #F65831;
                            --scalar-color-2: #ff9900;
                            --scalar-color-3: #F65831;
                            --scalar-color-accent: #F65831;
                            --scalar-background-1: #0A0F1A;
                            --scalar-background-2: #111827;
                            --scalar-background-3: #1a2332;
                            --scalar-border-color: rgba(246, 88, 49, 0.15);
                        }
                        /* ── Light mode ── */
                        .light-mode {
                            --scalar-color-1: #F65831;
                            --scalar-color-2: #ff9900;
                            --scalar-color-3: #F65831;
                            --scalar-color-accent: #F65831;
                            --scalar-background-1: #ffffff;
                            --scalar-background-2: #faf7f5;
                            --scalar-background-3: #f2eeeb;
                            --scalar-border-color: rgba(246, 88, 49, 0.12);
                        }
                        /* ── Typography ── */
                        .scalar-api-reference {
                            font-family: 'Rubik', system-ui, sans-serif;
                        }
                        h1, h2, h3, h4, h5, h6 {
                            font-family: 'Arvo', serif !important;
                        }
                        /* ── Sidebar branding ── */
                        .sidebar-search-container + div::before,
                        .t-doc__sidebar > div:first-child::before {
                            content: '';
                            display: block;
                            width: 32px;
                            height: 32px;
                            margin: 0 auto 8px;
                            background-image: url('/favicon.svg');
                            background-size: contain;
                            background-repeat: no-repeat;
                        }
                    `,
                    metaData: {
                        title: `${APP_CONFIG.NAME} API`,
                    },
                    // eslint-disable-next-line @typescript-eslint/no-explicit-any
                } as any}
            />
        </div>
    );
}
