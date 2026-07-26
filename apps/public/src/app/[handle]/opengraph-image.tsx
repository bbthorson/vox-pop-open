import { ImageResponse } from 'next/og';
import { serverProxy } from '@vox-pop/web-api/server-proxy';
import { APP_CONFIG } from '@vox-pop/web-api/config/app';
import { BRAND_COLORS, BRAND_FONTS } from '@vox-pop/ui/config/brand';
import { getInitials } from '@vox-pop/ui/lib/utils/get-initials';

export const runtime = 'nodejs';
export const alt = `${APP_CONFIG.NAME} profile`;
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

/**
 * Dynamic OG image for the public profile page.
 *
 * Layout: Dark background with large avatar dot, display name,
 * handle, prompt count, and brand CTA.
 *
 * Fonts served from public/fonts/ (shared with video service branding).
 */
export default async function OgImage({
    params,
}: {
    params: Promise<{ handle: string }>;
}) {
    const { handle: rawHandle } = await params;
    const handle = decodeURIComponent(rawHandle).toLowerCase().replace(/^@/, '');

    const baseUrl = APP_CONFIG.BASE_URL;

    // Host printed as the card's CTA. Derived from MARKETING_URL (the product's
    // front door) — `APP_CONFIG.DOMAIN` still defaults to the pre-cutover
    // `voxpop.com`, so every shared profile card was advertising a domain
    // that isn't ours any more.
    const brandHost = APP_CONFIG.MARKETING_URL.replace(/^https?:\/\//i, '');

    const [arvoData, rubikData] = await Promise.all([
        fetch(`${baseUrl}${BRAND_FONTS.files.heading}`).then(r => r.arrayBuffer()),
        fetch(`${baseUrl}${BRAND_FONTS.files.body}`).then(r => r.arrayBuffer()),
    ]);

    let displayName: string | null = null;
    let bio: string | null = null;
    let promptCount = 0;
    let initials = getInitials(handle);
    let avatarUrl: string | null = null;

    try {
        const profileData = await serverProxy.feeds.getCachedUserProfileData(handle);
        if (profileData?.profileUser) {
            const user = profileData.profileUser;
            displayName = user.displayName || null;
            bio = user.bio || null;
            initials = getInitials(user.displayName || handle);
            avatarUrl = user.avatarUrl || null;
            promptCount = profileData.allPromptsWithReplies?.filter(
                p => p.record.status === 'live'
            ).length || 0;
        }
    } catch {
        // Fall back to defaults
    }

    // Inline the real avatar as a data URI rather than handing Satori a remote
    // URL: a fetch it can't resolve (expired signed URL, storage hiccup) throws
    // out of ImageResponse and costs us the ENTIRE card, so we'd rather own the
    // failure and fall back to initials. Previously the card always showed
    // initials even when the profile had a perfectly good avatar.
    let avatarDataUri: string | null = null;
    if (avatarUrl) {
        try {
            const res = await fetch(avatarUrl);
            const contentType = res.headers.get('content-type') || '';
            // Guard the content type too — Satori can only decode raster
            // formats here, and an HTML error page would render as garbage.
            if (res.ok && /^image\/(png|jpe?g|webp)$/.test(contentType)) {
                const buf = Buffer.from(await res.arrayBuffer());
                avatarDataUri = `data:${contentType};base64,${buf.toString('base64')}`;
            }
        } catch {
            // Keep initials.
        }
    }

    if (bio && bio.length > 80) bio = bio.slice(0, 79) + '…';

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
                {/* Large avatar dot — the real avatar when we could inline it,
                    initials on the coral dot otherwise. */}
                <div
                    style={{
                        width: '120px',
                        height: '120px',
                        borderRadius: '50%',
                        backgroundColor: BRAND_COLORS.primary,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: '44px',
                        fontWeight: 700,
                        color: BRAND_COLORS.textLight,
                        fontFamily: 'Arvo',
                        marginBottom: '28px',
                        overflow: 'hidden',
                    }}
                >
                    {avatarDataUri ? (
                        // Satori renders this to a PNG — next/image is neither
                        // available nor meaningful inside ImageResponse.
                        <img
                            src={avatarDataUri}
                            alt=""
                            width={120}
                            height={120}
                            style={{ width: '120px', height: '120px', objectFit: 'cover' }}
                        />
                    ) : (
                        initials
                    )}
                </div>

                {/* Display name (only if different from handle) */}
                {displayName && (
                    <div
                        style={{
                            fontSize: '36px',
                            fontWeight: 700,
                            color: BRAND_COLORS.textLight,
                            fontFamily: 'Arvo',
                            marginBottom: '8px',
                        }}
                    >
                        {displayName}
                    </div>
                )}

                {/* Handle */}
                <div
                    style={{
                        fontSize: displayName ? '22px' : '36px',
                        color: displayName ? BRAND_COLORS.primary : BRAND_COLORS.textLight,
                        fontWeight: displayName ? 600 : 700,
                        fontFamily: displayName ? 'Rubik' : 'Arvo',
                        marginBottom: bio ? '16px' : '24px',
                    }}
                >
                    @{handle}
                </div>

                {/* Bio */}
                {bio && (
                    <div
                        style={{
                            fontSize: '18px',
                            color: BRAND_COLORS.textMuted,
                            textAlign: 'center',
                            lineHeight: 1.4,
                            maxWidth: '700px',
                            marginBottom: '24px',
                        }}
                    >
                        {bio}
                    </div>
                )}

                {/* Prompt count + CTA */}
                <div
                    style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '32px',
                        marginTop: '8px',
                    }}
                >
                    {promptCount > 0 && (
                        <div
                            style={{
                                fontSize: '18px',
                                color: BRAND_COLORS.textSubtle,
                            }}
                        >
                            {promptCount} {promptCount === 1 ? 'prompt' : 'prompts'}
                        </div>
                    )}
                    <div
                        style={{
                            fontSize: '18px',
                            color: BRAND_COLORS.textSubtle,
                        }}
                    >
                        {brandHost}
                    </div>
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
