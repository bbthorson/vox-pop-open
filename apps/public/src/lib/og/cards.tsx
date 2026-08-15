import React from 'react';
import { BRAND_COLORS, BRAND_FONTS } from '@vox-pop/ui/config/brand';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * The OG card layouts, ported from the two `next/og` handlers deleted in the
 * Astro migration (recoverable at `8f072f8^`). Same composition, same brand
 * constants — this is a restoration, not a redesign.
 *
 * ## Writing for satori, not for a browser
 *
 * Satori implements a subset of CSS and is stricter than any browser:
 *
 * - Every element with more than one child needs an explicit `display: flex`.
 *   There is no block layout; a missing `display` throws at render time. Note
 *   that `@{handle}` is TWO children (a string and an expression) — text like
 *   that has to be a single template literal, or the card fails to render at
 *   all. `cards.test.ts` exists largely to catch exactly this.
 * - No `gap` shorthand ambiguity, no `background` shorthand — longhand only.
 * - Text can't be styled by inheritance alone in every case, so sizes and
 *   colors are set on the element that holds the text.
 *
 * Keep new cards inside this vocabulary rather than reaching for CSS that
 * "should" work.
 */

/** Host printed as the card's CTA — the product's front door. */
const brandHost = APP_CONFIG.MARKETING_URL.replace(/^https?:\/\//i, '');

/** Satori has no text overflow; long strings have to be cut before layout. */
function truncate(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

const cardRoot: React.CSSProperties = {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: BRAND_COLORS.bgDark,
    fontFamily: BRAND_FONTS.body,
    padding: '60px',
};

const ctaStyle: React.CSSProperties = {
    fontSize: '16px',
    color: BRAND_COLORS.textSubtle,
    marginTop: '16px',
};

/**
 * The two-dot brand metaphor: a filled "listen" dot carrying the creator's
 * initials, a connector, and an empty "reply" dot waiting to be filled.
 */
function DotPairMark({ initials }: { initials: string }) {
    return (
        <div
            style={{
                display: 'flex',
                alignItems: 'center',
                gap: '24px',
                marginBottom: '40px',
            }}
        >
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
                    fontFamily: BRAND_FONTS.heading,
                }}
            >
                {initials}
            </div>

            <div
                style={{
                    width: '60px',
                    height: '3px',
                    backgroundColor: BRAND_COLORS.border,
                    borderRadius: '2px',
                }}
            />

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
    );
}

export interface PromptCardInput {
    title: string;
    description?: string | null;
    handle: string;
    initials: string;
}

/** Card for `/@handle/promptId` — the surface every share link points at. */
export function promptCard({ title, description, handle, initials }: PromptCardInput) {
    const shownTitle = truncate(title || 'Voice Prompt', 60);
    const shownDescription = description ? truncate(description, 100) : null;

    return (
        <div style={cardRoot}>
            <DotPairMark initials={initials} />

            <div
                style={{
                    fontSize: '40px',
                    fontWeight: 700,
                    color: BRAND_COLORS.textLight,
                    fontFamily: BRAND_FONTS.heading,
                    textAlign: 'center',
                    lineHeight: 1.2,
                    maxWidth: '900px',
                    marginBottom: shownDescription ? '12px' : '20px',
                }}
            >
                {shownTitle}
            </div>

            {shownDescription && (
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
                    {shownDescription}
                </div>
            )}

            <div
                style={{
                    fontSize: '22px',
                    color: BRAND_COLORS.primaryOnDark,
                    fontWeight: 600,
                    marginBottom: '8px',
                }}
            >
                {`@${handle}`}
            </div>

            <div style={ctaStyle}>{`Tap to listen and reply · ${brandHost}`}</div>
        </div>
    );
}

export interface ProfileCardInput {
    displayName?: string | null;
    handle: string;
    bio?: string | null;
    initials: string;
    /** Inlined avatar as a data URI, or null to fall back to initials. */
    avatarDataUri?: string | null;
    promptCount?: number;
}

/** Card for `/@handle` — a creator or org profile. */
export function profileCard({
    displayName,
    handle,
    bio,
    initials,
    avatarDataUri,
    promptCount = 0,
}: ProfileCardInput) {
    const shownBio = bio ? truncate(bio, 80) : null;

    return (
        <div style={cardRoot}>
            {/* The real avatar when we could inline it, initials on the coral
                dot otherwise. */}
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
                    fontFamily: BRAND_FONTS.heading,
                    marginBottom: '28px',
                    overflow: 'hidden',
                }}
            >
                {avatarDataUri ? (
                    <img
                        src={avatarDataUri}
                        width={120}
                        height={120}
                        style={{ width: '120px', height: '120px', objectFit: 'cover' }}
                    />
                ) : (
                    initials
                )}
            </div>

            {displayName && (
                <div
                    style={{
                        fontSize: '44px',
                        fontWeight: 700,
                        color: BRAND_COLORS.textLight,
                        fontFamily: BRAND_FONTS.heading,
                        textAlign: 'center',
                        lineHeight: 1.2,
                        maxWidth: '900px',
                        marginBottom: '8px',
                    }}
                >
                    {truncate(displayName, 40)}
                </div>
            )}

            <div
                style={{
                    fontSize: '24px',
                    color: BRAND_COLORS.primaryOnDark,
                    fontWeight: 600,
                    marginBottom: shownBio ? '16px' : '8px',
                }}
            >
                {`@${handle}`}
            </div>

            {shownBio && (
                <div
                    style={{
                        fontSize: '20px',
                        color: BRAND_COLORS.textMuted,
                        textAlign: 'center',
                        lineHeight: 1.4,
                        maxWidth: '800px',
                    }}
                >
                    {shownBio}
                </div>
            )}

            <div style={ctaStyle}>
                {promptCount > 0
                    ? `${promptCount} voice ${promptCount === 1 ? 'prompt' : 'prompts'} · ${brandHost}`
                    : `Leave a voice message · ${brandHost}`}
            </div>
        </div>
    );
}

/**
 * The card served when a specific one can't be built — a BFF read failed, or
 * the handle/prompt didn't resolve.
 *
 * Deliberately still a card rather than an error: the page has already told the
 * crawler an image exists, and a generic branded unfurl beats a blank one.
 */
export function fallbackCard() {
    return (
        <div style={cardRoot}>
            <DotPairMark initials="VP" />

            <div
                style={{
                    fontSize: '44px',
                    fontWeight: 700,
                    color: BRAND_COLORS.textLight,
                    fontFamily: BRAND_FONTS.heading,
                    textAlign: 'center',
                    lineHeight: 1.2,
                    maxWidth: '900px',
                    marginBottom: '12px',
                }}
            >
                {APP_CONFIG.NAME}
            </div>

            <div
                style={{
                    fontSize: '22px',
                    color: BRAND_COLORS.textMuted,
                    textAlign: 'center',
                    maxWidth: '800px',
                }}
            >
                Collect studio-quality voice messages from your audience.
            </div>

            <div style={ctaStyle}>{brandHost}</div>
        </div>
    );
}
