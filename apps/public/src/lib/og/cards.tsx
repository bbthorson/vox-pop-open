import React from 'react';
import { BRAND_COLORS, BRAND_FONTS } from '@vox-pop/ui/config/brand';
import { APP_CONFIG } from '@vox-pop/bff-client/config/app';

/**
 * The OG card layouts. The profile and fallback cards are ported from the two
 * `next/og` handlers deleted in the Astro migration (recoverable at
 * `8f072f8^`). The prompt card was redesigned after it: a horizontal
 * "creator asks → you reply" composition rather than the centered stack.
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
 *
 * ## Register
 *
 * Every card is drawn in the editorial register — warm paper, warm ink, the
 * coral — because every card unfurls a public page drawn in it, and the share
 * video (`apps/web/src/lib/share-video/draw.ts`) uses the same palette, so the
 * unfurl, the video and the page read as one surface.
 */

/** Host printed as the card's CTA — the product's front door. */
const brandHost = APP_CONFIG.MARKETING_URL.replace(/^https?:\/\//i, '');

/** Satori has no text overflow; long strings have to be cut before layout. */
function truncate(value: string, max: number): string {
    return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

/**
 * `truncate`, but ending on a word boundary when there is one reasonably
 * close — "one piece…" rather than "one piec…". Falls back to the hard cut for
 * a single enormous word.
 */
function truncateAtWord(value: string, max: number): string {
    if (value.length <= max) return value;
    const cut = value.slice(0, max - 1);
    const lastSpace = cut.lastIndexOf(' ');
    const base = lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut;
    return `${base.replace(/[\s,;:.\u2014\u2013-]+$/u, '')}…`;
}

const cardRoot: React.CSSProperties = {
    width: '100%',
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: BRAND_COLORS.bgPaper,
    fontFamily: BRAND_FONTS.body,
    padding: '60px',
};

const ctaStyle: React.CSSProperties = {
    fontSize: '18px',
    color: BRAND_COLORS.inkMuted,
    marginTop: '16px',
};

/**
 * Lucide's `audio-lines`: the listen dot's face when there is no avatar to put
 * in it. Initials read as a placeholder; this reads as what the dot means, a
 * voice. The share video's listen dot draws the same glyph.
 */
function SpeakingIcon({ size, color }: { size: number; color: string }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
        >
            <path d="M2 10v3M6 6v11M10 3v18M14 8v7M18 5v13M22 10v3" />
        </svg>
    );
}

/**
 * The Vox Pop lockup: the app tile (`public/favicon.svg`, redrawn as markup so
 * satori needs no image fetch) beside the Arvo wordmark, as the site header
 * sets them. `size` is the tile's side; the wordmark is sized from it.
 */
function Lockup({ size }: { size: number }) {
    const u = size / 64;
    return (
        <div style={{ display: 'flex', alignItems: 'center' }}>
            <div
                style={{
                    width: `${size}px`,
                    height: `${size}px`,
                    borderRadius: `${14 * u}px`,
                    backgroundColor: BRAND_COLORS.primary,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                }}
            >
                <div
                    style={{
                        width: `${20 * u}px`,
                        height: `${20 * u}px`,
                        marginTop: `${9 * u}px`,
                        borderRadius: '50%',
                        backgroundColor: BRAND_COLORS.textLight,
                    }}
                />
                <div
                    style={{
                        width: `${20 * u}px`,
                        height: `${20 * u}px`,
                        marginTop: `${6 * u}px`,
                        borderRadius: '50%',
                        border: `${4 * u}px solid ${BRAND_COLORS.textLight}`,
                    }}
                />
            </div>
            <div
                style={{
                    marginLeft: `${size * 0.28}px`,
                    fontSize: `${size * 0.72}px`,
                    fontWeight: 700,
                    color: BRAND_COLORS.ink,
                    fontFamily: BRAND_FONTS.heading,
                }}
            >
                {APP_CONFIG.NAME}
            </div>
        </div>
    );
}

/**
 * A card with the lockup signed in its bottom-right corner. A footer row in
 * the flow rather than an absolutely positioned overlay: satori counts an
 * absolute child in a flex row's gap arithmetic anyway, which pushed the
 * prompt card's reply column off the edge.
 */
function SignedCard({ children }: { children: React.ReactNode }) {
    return (
        <div
            style={{
                width: '100%',
                height: '100%',
                display: 'flex',
                flexDirection: 'column',
                backgroundColor: BRAND_COLORS.bgPaper,
                fontFamily: BRAND_FONTS.body,
            }}
        >
            {children}
            <div style={{ display: 'flex', justifyContent: 'flex-end', padding: '0 40px 30px' }}>
                <Lockup size={36} />
            </div>
        </div>
    );
}

/**
 * The two-dot brand metaphor: a filled "listen" dot with a voice in it, a
 * connector, and an empty "reply" ring with a mic, waiting to be filled.
 */
function DotPairMark() {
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
                }}
            >
                <SpeakingIcon size={40} color={BRAND_COLORS.textLight} />
            </div>

            <div
                style={{
                    width: '60px',
                    height: '3px',
                    backgroundColor: BRAND_COLORS.rule,
                    borderRadius: '2px',
                }}
            />

            <div
                style={{
                    width: '80px',
                    height: '80px',
                    borderRadius: '50%',
                    border: `6px solid ${BRAND_COLORS.primary}`,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                }}
            >
                <MicIcon size={34} color={BRAND_COLORS.primary} />
            </div>
        </div>
    );
}

interface PromptCardInput {
    title: string;
    handle: string;
    /** Inlined avatar as a data URI, or null to draw the speaking glyph instead. */
    avatarDataUri?: string | null;
    /** Prompt audio length (Antiphony `embed.durationMs`), when known. */
    durationMs?: number | null;
    /** Replies so far, from the prompt read the route already makes. */
    replyCount?: number | null;
}

/** `12000` → `"0:12"`. Null for anything that wouldn't read as a length. */
export function formatDuration(ms: number | null | undefined): string | null {
    if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
    const totalSeconds = Math.round(ms / 1000);
    if (totalSeconds < 1) return null;
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * The muted line under the title: "0:12 voice prompt · 3 replies". Each half
 * appears only when its data does, and the whole line is null when neither
 * does — a card with no line reads better than one saying "0 replies".
 */
export function promptMetaLine({
    durationMs,
    replyCount,
}: Pick<PromptCardInput, 'durationMs' | 'replyCount'>): string | null {
    const parts: string[] = [];
    const duration = formatDuration(durationMs);
    if (duration) parts.push(`${duration} voice prompt`);
    if (typeof replyCount === 'number' && replyCount > 0) {
        parts.push(`${replyCount} ${replyCount === 1 ? 'reply' : 'replies'}`);
    }
    return parts.length > 0 ? parts.join(' · ') : null;
}

/** Lucide-style microphone, drawn on a 24-unit grid at a 2-unit stroke. */
function MicIcon({ size, color }: { size: number; color: string }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke={color}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
        >
            <rect x="9" y="2.5" width="6" height="11.5" rx="3" />
            <path d="M18.5 10.5v.5a6.5 6.5 0 0 1-13 0v-.5" />
            <path d="M12 17.5v4" />
        </svg>
    );
}

/**
 * Card for `/@handle/promptId` — the surface every share link points at.
 *
 * Three columns read left to right as the product's one interaction: the
 * creator (a filled brand-red dot carrying their avatar), what they asked, and
 * an empty ring with a mic — the reply that's waiting for you.
 *
 * Every accent is `BRAND_COLORS.primary`, the canonical brand red: the card is
 * artwork the product owner specified in the brand red, and on warm paper it
 * clears AA as text too. The lockup sits in the bottom-right corner, under the
 * reply column, so the card names the product without competing with the
 * question.
 */
export function promptCard({
    title,
    handle,
    avatarDataUri,
    durationMs,
    replyCount,
}: PromptCardInput) {
    // Two layers of overflow protection. The word-boundary cut is sized so a
    // typical title fits the column's four lines (~18 characters each at
    // 46px Arvo) and ends on a whole word. `lineClamp` — which satori honours
    // only on `display: block` — is the backstop for text wider than that
    // estimate (all caps, long words): it ends the fourth line with an
    // ellipsis instead of letting the title push the meta line off the card.
    const shownTitle = truncateAtWord(title || 'Voice Prompt', 72);
    const shownHandle = truncate(handle, 34);
    const meta = promptMetaLine({ durationMs, replyCount });

    return (
        <SignedCard>
            <div
                style={{
                    width: '100%',
                    flexGrow: 1,
                    display: 'flex',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: '52px',
                    padding: '40px 64px 0',
                }}
            >
                {/* The creator: avatar on the filled brand dot, the speaking glyph
                    when there is no avatar we could inline. */}
                <div
                    style={{
                        width: '220px',
                        height: '220px',
                        flexShrink: 0,
                        borderRadius: '50%',
                        backgroundColor: BRAND_COLORS.primary,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        overflow: 'hidden',
                    }}
                >
                    {avatarDataUri ? (
                        <img
                            src={avatarDataUri}
                            width={196}
                            height={196}
                            style={{
                                width: '196px',
                                height: '196px',
                                borderRadius: '50%',
                                objectFit: 'cover',
                            }}
                        />
                    ) : (
                        <SpeakingIcon size={104} color={BRAND_COLORS.textLight} />
                    )}
                </div>

                {/* What they asked. An explicit width — the card's 1200 less
                    the padding (128), the two dot columns (220 + 240) and the
                    two gaps (104). As a `flexBasis: 0` grow/shrink column,
                    satori sized it to the title's longest line instead, and
                    the reply column ran off the right edge, clipping "Reply
                    with your voice". */}
                <div
                    style={{
                        display: 'flex',
                        flexDirection: 'column',
                        width: '508px',
                        flexShrink: 0,
                        minWidth: 0,
                    }}
                >
                    {/* The handle shrinks and ellipsizes; "asks" never does, so a
                        long handle can't push the verb off the line. */}
                    <div
                        style={{
                            display: 'flex',
                            fontSize: '26px',
                            fontWeight: 600,
                            color: BRAND_COLORS.primary,
                            marginBottom: '18px',
                        }}
                    >
                        <div style={{ display: 'block', lineClamp: 1, flexShrink: 1, minWidth: 0 }}>
                            {`@${shownHandle}`}
                        </div>
                        <div style={{ flexShrink: 0, marginLeft: '8px' }}>asks</div>
                    </div>

                    <div
                        style={{
                            display: 'block',
                            lineClamp: 4,
                            wordBreak: 'break-word',
                            fontSize: '46px',
                            fontWeight: 700,
                            lineHeight: 1.16,
                            color: BRAND_COLORS.ink,
                            fontFamily: BRAND_FONTS.heading,
                        }}
                    >
                        {shownTitle}
                    </div>

                    {meta && (
                        <div
                            style={{
                                fontSize: '22px',
                                color: BRAND_COLORS.inkMuted,
                                marginTop: '22px',
                            }}
                        >
                            {meta}
                        </div>
                    )}
                </div>

                {/* The reply that's waiting: an empty ring with a mic. */}
                <div
                    style={{
                        width: '240px',
                        flexShrink: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                    }}
                >
                    <div
                        style={{
                            width: '210px',
                            height: '210px',
                            borderRadius: '50%',
                            border: `14px solid ${BRAND_COLORS.primary}`,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                        }}
                    >
                        <MicIcon size={86} color={BRAND_COLORS.primary} />
                    </div>
                    <div
                        style={{
                            marginTop: '22px',
                            fontSize: '22px',
                            fontWeight: 600,
                            color: BRAND_COLORS.primary,
                            textAlign: 'center',
                        }}
                    >
                        Reply with your voice
                    </div>
                </div>
            </div>
        </SignedCard>
    );
}

interface ProfileCardInput {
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
        <SignedCard>
            <div style={{ ...cardRoot, height: 'auto', flexGrow: 1, paddingBottom: 0 }}>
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
                            color: BRAND_COLORS.ink,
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
                        color: BRAND_COLORS.primary,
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
                            color: BRAND_COLORS.inkMuted,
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
        </SignedCard>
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
            <DotPairMark />

            <div
                style={{
                    fontSize: '44px',
                    fontWeight: 700,
                    color: BRAND_COLORS.ink,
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
                    color: BRAND_COLORS.inkMuted,
                    textAlign: 'center',
                    maxWidth: '800px',
                }}
            >
                Collect voice messages from your audience.
            </div>

            <div style={ctaStyle}>{brandHost}</div>
        </div>
    );
}
