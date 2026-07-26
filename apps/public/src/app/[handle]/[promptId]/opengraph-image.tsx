import { ImageResponse } from 'next/og';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { BRAND_COLORS, BRAND_FONTS } from '@vox-pop/ui/config/brand';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';

export const runtime = 'nodejs';
export const alt = `${APP_CONFIG.NAME} prompt`;
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/**
 * Dynamic OG image for the public prompt page.
 *
 * Layout: Dark background with two-dot brand metaphor,
 * prompt title, creator handle, and CTA.
 *
 * Fonts served from public/fonts/ (shared with video service branding).
 */
export default async function OgImage({
    params,
}: {
    params: Promise<{ handle: string; promptId: string }>;
}) {
    const { handle: rawHandle, promptId } = await params;
    const handle = decodeURIComponent(rawHandle).toLowerCase().replace(/^@/, '');

    const baseUrl = APP_CONFIG.BASE_URL;

    // Host printed as the card's CTA. Derived from MARKETING_URL (the product's
    // front door) — `APP_CONFIG.DOMAIN` still defaults to the pre-cutover
    // `voxpop.com`, so every shared prompt card was advertising a domain that
    // isn't ours any more.
    const brandHost = APP_CONFIG.MARKETING_URL.replace(/^https?:\/\//i, '');

    const [arvoData, rubikData] = await Promise.all([
        fetch(`${baseUrl}${BRAND_FONTS.files.heading}`).then(r => r.arrayBuffer()),
        fetch(`${baseUrl}${BRAND_FONTS.files.body}`).then(r => r.arrayBuffer()),
    ]);

    let title = 'Voice Prompt';
    let description: string | null = null;
    let initials = getInitials(handle);

    try {
        const [user, prompt] = await Promise.all([
            serverProxy.users.getCachedUserData(handle),
            serverProxy.prompts.getCachedPromptData(promptId),
        ]);

        if (prompt) {
            title = prompt.record.title;
            description = prompt.record.description || null;
        }
        if (user) {
            initials = getInitials(user.displayName || handle);
        }
    } catch {
        // Fall back to defaults
    }

    // Truncate for visual fit
    if (title.length > 60) title = title.slice(0, 59) + '…';
    if (description && description.length > 100) description = description.slice(0, 99) + '…';

    return new ImageResponse(
        (
            <div
                style={{
                    width: '100%',
                    height: '100%',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: BRAND_COLORS.bgDark,
                    fontFamily: 'Rubik',
                    padding: '60px',
                }}
            >
                {/* Top: Two dots with connection line */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '24px',
                        marginBottom: '40px',
                    }}
                >
                    {/* Filled dot (listen) — with initials */}
                    <div
                        style={{
                            width: '80px',
                            height: '80px',
                            borderRadius: '50%',
                            backgroundColor: BRAND_COLORS.primary,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            fontSize: '28px',
                            fontWeight: 700,
                            color: BRAND_COLORS.textLight,
                            fontFamily: 'Arvo',
                        }}
                    >
                        {initials}
                    </div>

                    {/* Connection line */}
                    <div
                        style={{
                            width: '60px',
                            height: '3px',
                            backgroundColor: BRAND_COLORS.border,
                            borderRadius: '2px',
                        }}
                    />

                    {/* Empty dot (reply) */}
                    <div
                        style={{
                            width: '80px',
                            height: '80px',
                            borderRadius: '50%',
                            border: `3px solid ${BRAND_COLORS.borderLight}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                    >
                        <div
                            style={{
                                width: '16px',
                                height: '16px',
                                borderRadius: '50%',
                                backgroundColor: BRAND_COLORS.borderLight,
                            }}
                        />
                    </div>
                </div>

                {/* Title */}
                <div
                    style={{
                        fontSize: '40px',
                        fontWeight: 700,
                        color: BRAND_COLORS.textLight,
                        fontFamily: 'Arvo',
                        textAlign: 'center',
                        lineHeight: 1.2,
                        maxWidth: '900px',
                        marginBottom: description ? '12px' : '20px',
                    }}
                >
                    {title}
                </div>

                {/* Description */}
                {description && (
                    <div
                        style={{
                            fontSize: '20px',
                            color: BRAND_COLORS.textMuted,
                            textAlign: 'center',
                            lineHeight: 1.4,
                            maxWidth: '800px',
                            marginBottom: '20px',
                        }}
                    >
                        {description}
                    </div>
                )}

                {/* Handle */}
                <div
                    style={{
                        fontSize: '22px',
                        color: BRAND_COLORS.primary,
                        fontWeight: 600,
                        marginBottom: '8px',
                    }}
                >
                    @{handle}
                </div>

                {/* CTA */}
                <div
                    style={{
                        fontSize: '16px',
                        color: BRAND_COLORS.textSubtle,
                        marginTop: '16px',
                    }}
                >
                    Tap to listen and reply · {brandHost}
                </div>
            </div>
        ),
        {
            ...size,
            fonts: [
                {
                    name: 'Arvo',
                    data: arvoData,
                    style: 'normal',
                    weight: 700,
                },
                {
                    name: 'Rubik',
                    data: rubikData,
                    style: 'normal',
                    weight: 400,
                },
            ],
        },
    );
}
